import type { ServerResponse } from "node:http";
import { isIP } from "node:net";

export interface HostConfig {
  bindHost?: string;
  allowedHosts?: string;
  allowedOrigins?: string;
  trustProxy?: boolean;
}

export interface ResolvedHostConfig {
  bindHost: string;
  hosts: string[];
  origins: string[];
  trustProxy: boolean;
}

export function hostConfig(env: Record<string, string | undefined> = process.env): HostConfig {
  return {
    bindHost: env.DECUPA_BIND_HOST,
    allowedHosts: env.DECUPA_ALLOWED_HOSTS,
    allowedOrigins: env.DECUPA_ALLOWED_ORIGINS,
    trustProxy: env.DECUPA_TRUST_PROXY === "1" || env.DECUPA_TRUST_PROXY === "true",
  };
}

export function resolveHostConfig(config: HostConfig): ResolvedHostConfig {
  return {
    bindHost: config.bindHost?.trim() || "127.0.0.1",
    hosts: splitList(config.allowedHosts),
    origins: splitOrigins(config.allowedOrigins),
    trustProxy: config.trustProxy === true,
  };
}

export function isLoopbackBind(host: string): boolean {
  const value = host.trim().toLowerCase();
  if (value === "localhost") return true;
  if (isIP(value) === 4) return value.startsWith("127.");
  if (isIP(value) === 6) return value === "::1" || value.startsWith("::ffff:127.");
  return false;
}

export function assertSafeBind(config: ResolvedHostConfig, authPassword: string | undefined): void {
  if (isLoopbackBind(config.bindHost)) return;
  if (!authPassword) throw new Error("DECUPA_BIND_HOST fora do loopback exige DECUPA_AUTH_PASSWORD");
  if (authPassword === "troque-esta-senha" || authPassword.length < 12) {
    throw new Error("DECUPA_BIND_HOST fora do loopback exige DECUPA_AUTH_PASSWORD com pelo menos 12 caracteres e diferente da do exemplo");
  }
}

function splitList(value: string | undefined): string[] {
  return (value ?? "").split(",").map(item => item.trim().toLowerCase()).filter(Boolean);
}

function splitOrigins(value: string | undefined): string[] {
  return splitList(value).map(item => {
    try { return new URL(item).origin.toLowerCase(); }
    catch { return item; }
  });
}

export function formatHostForUrl(host: string): string {
  const value = host.trim();
  if (value.startsWith("[") && value.endsWith("]")) return value;
  return isIP(value) === 6 ? `[${value}]` : value;
}

function localHost(port: number, bindHost: string): string[] {
  const hosts = [`127.0.0.1:${port}`, `localhost:${port}`];
  if (isLoopbackBind(bindHost)) hosts.push(`${formatHostForUrl(bindHost)}:${port}`);
  return hosts;
}

function resolved(config: HostConfig | ResolvedHostConfig | undefined): ResolvedHostConfig {
  if (config && "hosts" in config) return config;
  return resolveHostConfig(config ?? {});
}

interface ParsedHost {
  name: string;
  port?: string;
}

function parseHost(value: string): ParsedHost | undefined {
  const text = value.trim().toLowerCase();
  if (text.startsWith("[")) {
    const close = text.indexOf("]");
    if (close < 0) return undefined;
    const name = text.slice(1, close);
    const rest = text.slice(close + 1);
    if (rest === "") return { name };
    if (!/^:\d+$/.test(rest)) return undefined;
    return { name, port: rest.slice(1) };
  }
  const colon = text.lastIndexOf(":");
  if (colon >= 0 && /^\d+$/.test(text.slice(colon + 1))) {
    return { name: text.slice(0, colon), port: text.slice(colon + 1) };
  }
  return { name: text };
}

function hostMatches(value: string, allowed: string, port: number): boolean {
  const actual = parseHost(value);
  const expected = parseHost(allowed);
  if (!actual || !expected || actual.name !== expected.name) return false;
  if (expected.port !== undefined) return actual.port === expected.port;
  return actual.port === undefined || actual.port === "80" || actual.port === "443" || actual.port === String(port);
}

function localOriginAllowed(origin: string, port: number, bindHost: string): boolean {
  return localHost(port, bindHost).some(host => origin === `http://${host}`);
}

function forwardedProto(config: ResolvedHostConfig, req?: { headers: { [key: string]: string | string[] | undefined } }): string | undefined {
  if (!config.trustProxy) return undefined;
  return req?.headers["x-forwarded-proto"]?.toString().split(",")[0].trim().toLowerCase();
}

export function effectiveHost(
  req: { headers: { host?: string; [key: string]: string | string[] | undefined } },
  config?: HostConfig | ResolvedHostConfig,
): string | undefined {
  const c = resolved(config);
  if (c.trustProxy) {
    const forwarded = req.headers["x-forwarded-host"];
    if (typeof forwarded === "string" && forwarded.split(",")[0].trim()) return forwarded.split(",")[0].trim().toLowerCase();
  }
  return req.headers.host?.toLowerCase();
}

export function originAllowed(
  origin: string | undefined,
  port: number,
  config?: HostConfig | ResolvedHostConfig,
  req?: { headers: { [key: string]: string | string[] | undefined } },
): boolean {
  if (origin === undefined) return true;
  const c = resolved(config);
  const value = origin.toLowerCase();
  if (forwardedProto(c, req) === "https" && !value.startsWith("https://")) return false;
  if (localOriginAllowed(value, port, c.bindHost)) return true;
  if (c.origins.length) return c.origins.includes(value);
  let parsed: URL;
  try { parsed = new URL(value); } catch { return false; }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
  const originPort = parsed.port || (parsed.protocol === "https:" ? "443" : "80");
  const hostname = parsed.hostname.replace(/^\[|\]$/g, "");
  const originHost = hostname.includes(":") ? `[${hostname}]:${originPort}` : `${hostname}:${originPort}`;
  return c.hosts.some(host => hostMatches(originHost, host, port));
}

export function hostAllowed(host: string | undefined, port: number, config?: HostConfig | ResolvedHostConfig): boolean {
  if (host === undefined) return false;
  const c = resolved(config);
  const value = host.toLowerCase();
  return localHost(port, c.bindHost).some(local => value === local)
    || c.hosts.some(allowed => hostMatches(value, allowed, port));
}

export function guardLocalRequest(
  req: { headers: { host?: string; [key: string]: string | string[] | undefined } },
  res: ServerResponse,
  port: number,
  config?: HostConfig | ResolvedHostConfig,
): boolean {
  res.setHeader("content-security-policy", "frame-ancestors 'none'");
  res.setHeader("x-frame-options", "DENY");
  if (hostAllowed(effectiveHost(req, config), port, config)) return true;
  const payload = JSON.stringify({ error: "host não permitido" });
  res.writeHead(403, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(payload),
    "cache-control": "no-store",
  });
  res.end(payload);
  return false;
}
