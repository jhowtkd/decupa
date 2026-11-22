import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { request } from "node:https";
import { setTimeout as delay } from "node:timers/promises";
import { CreateBucketCommand, GetObjectCommand, HeadObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";

const { S3_PRIVATE_BUCKET: privateBucket, S3_PUBLIC_BUCKET: publicBucket, S3_DIRECT_PORT, CADDY_PORT } = process.env;
const privateOrigin = "https://signed.test";
const publicOrigin = "https://assets.test";
const appOrigin = "https://adscale.test";
const key = "folder/espaço +%/payload.bin";
const publicUrl = `${publicOrigin}/${publicBucket}/${key.split("/").map(encodeURIComponent).join("/")}`;
const content = "0123456789";
const legacyFixtures = [
  { key: "legacy/inline.html", type: "text/html; charset=utf-8", disposition: "inline", body: "<p>Fixture benigna</p>" },
  { key: "legacy/no-disposition.svg", type: "image/svg+xml", body: '<svg xmlns="http://www.w3.org/2000/svg"/>' },
  { key: "legacy/mixed-case.svg", type: "Image/SVG+XML; charset=utf-8", disposition: "inline", body: '<svg xmlns="http://www.w3.org/2000/svg"/>' },
  { key: "legacy/generic.html", type: "application/octet-stream", body: "<p>Fixture benigna</p>" },
  { key: "legacy/legacy.xhtml", type: "application/xhtml+xml", disposition: "inline", body: "<html/>" },
  { key: "media/image.png", type: "image/png", disposition: "inline", body: "fixture", inline: true },
];
const contentHeaders = {
  "content-type": "application/octet-stream",
  "content-disposition": "attachment",
  "content-length": content.length,
};
const credentials = { accessKeyId: "SMOKE_ACCESS_CANARY", secretAccessKey: "smoke-app-only" };
const options = { region: "us-east-1", credentials, forcePathStyle: true, requestChecksumCalculation: "WHEN_REQUIRED" };
const directEndpoint = `http://127.0.0.1:${S3_DIRECT_PORT}`;
const browser = new S3Client({ ...options, endpoint: privateOrigin });

async function signed(command, extra) {
  return new URL(await getSignedUrl(browser, command, { expiresIn: 300, ...extra }));
}

function proxy(url, method = "GET", headers = {}, body) {
  const rawUrl = url.toString();
  const target = new URL(rawUrl);
  return new Promise((resolve, reject) => {
    const req = request({
      hostname: "127.0.0.1",
      port: CADDY_PORT,
      servername: target.hostname,
      path: rawUrl.slice(target.origin.length) || "/",
      method,
      ca: readFileSync("root.crt"),
      headers: { host: target.host, ...headers },
      timeout: 5000,
    }, (response) => {
      let data = "";
      response.setEncoding("utf8");
      response.on("data", (chunk) => { data += chunk; });
      response.on("end", () => resolve({ status: response.statusCode, headers: response.headers, data }));
      response.on("error", reject);
    });
    req.on("error", reject);
    req.on("timeout", () => req.destroy(new Error("Timeout no proxy do ensaio")));
    req.end(body);
  });
}

async function retry(operation) {
  let error;
  for (let i = 0; i < 30; i++) {
    try { return await operation(); } catch (cause) { error = cause; await delay(500); }
  }
  throw error;
}

async function sites() {
  for (const [host, text] of [["decupa.test", "decupa"], ["bacofolio.test", "winefolio"], ["adscale.test", "adscale"]]) {
    await retry(async () => {
      const r = await proxy(`https://${host}/`);
      assert.equal(r.status, 200, host);
      assert.equal(r.data, text, host);
    });
  }
}

const object = { Bucket: privateBucket, Key: key };
const download = await signed(new GetObjectCommand(object));
const upload = await signed(new PutObjectCommand({
  ...object, ContentType: contentHeaders["content-type"],
  ContentDisposition: contentHeaders["content-disposition"], ContentLength: content.length,
}), { signableHeaders: new Set(["content-type", "content-disposition"]) });

async function setup() {
  const admin = new S3Client({ ...options, endpoint: directEndpoint,
    credentials: { accessKeyId: "smoke-admin", secretAccessKey: "smoke-bootstrap-only" } });
  await retry(() => admin.send(new CreateBucketCommand({ Bucket: privateBucket })));
  await admin.send(new CreateBucketCommand({ Bucket: publicBucket }));
  const app = new S3Client({ ...options, endpoint: directEndpoint });
  await app.send(new PutObjectCommand({
    Bucket: publicBucket, Key: key, Body: content,
    ContentType: contentHeaders["content-type"], ContentDisposition: "attachment",
  }));
  for (const Bucket of [privateBucket, publicBucket]) {
    for (const fixture of legacyFixtures) {
      await app.send(new PutObjectCommand({
        Bucket, Key: fixture.key, Body: fixture.body,
        ContentType: fixture.type, ContentDisposition: fixture.disposition,
      }));
    }
  }
  await sites();
  const result = await proxy(upload, "PUT", { ...contentHeaders, Cookie: "BROWSER_COOKIE_CANARY" }, content);
  const code = result.data.match(/<Code>([A-Za-z]+)<\/Code>/)?.[1];
  assert.equal(result.status, 200, `PUT assinado (${code ?? "sem código S3"})`);
}

async function verifyLegacyDelivery() {
  for (const fixture of legacyFixtures) {
    const object = { Bucket: privateBucket, Key: fixture.key };
    const publicObject = `${publicOrigin}/${publicBucket}/${fixture.key}`;
    for (const [method, Command] of [["GET", GetObjectCommand], ["HEAD", HeadObjectCommand]]) {
      for (const url of [publicObject, await signed(new Command(object))]) {
        const r = await proxy(url, method);
        assert.equal(r.status, 200, `${method} ${fixture.key}`);
        if (fixture.type === "application/octet-stream") {
          // SeaweedFS pode inferir HTML para o objeto com metadado genérico.
          assert.ok([fixture.type, "text/html; charset=utf-8"].includes(r.headers["content-type"]));
        } else {
          assert.equal(r.headers["content-type"], fixture.type);
        }
        assert.equal(r.headers["content-disposition"], fixture.inline ? "inline" : "attachment");
        if (!fixture.inline) assert.equal(r.headers["x-content-type-options"], "nosniff");
        assert.equal(r.data, method === "GET" ? fixture.body : "");
      }
      assert.equal((await proxy(`${privateOrigin}/${privateBucket}/${fixture.key}`, method)).status, 403);
      assert.equal((await proxy(`${publicOrigin}/${privateBucket}/${fixture.key}`, method)).status, 403);
    }
  }
  console.log("S3 smoke: HTML/SVG legado e mídia inline nos dois hosts OK");
}

async function verify() {
  await sites();
  await verifyLegacyDelivery();
  const preflight = {
    Origin: appOrigin, "Access-Control-Request-Method": "PUT",
    "Access-Control-Request-Headers": "content-type,content-disposition",
  };
  const cors = await proxy(upload, "OPTIONS", preflight);
  assert.ok([200, 204].includes(cors.status), "preflight permitido");
  assert.equal(cors.headers["access-control-allow-origin"], appOrigin);
  assert.ok(!cors.headers["access-control-allow-credentials"]);
  assert.equal((await proxy(upload, "OPTIONS", { ...preflight, Origin: "https://other.test" })).status, 403);
  assert.equal((await proxy(upload, "OPTIONS", { ...preflight, "Access-Control-Request-Method": "DELETE" })).status, 403);
  for (const url of [download, publicUrl]) {
    const r = await proxy(url, "GET", { Range: "bytes=2-4" });
    const code = r.data.match(/<Code>([A-Za-z]+)<\/Code>/)?.[1];
    assert.equal(r.status, 206, `Range em ${new URL(url).host} (${code ?? "sem código S3"})`);
    assert.equal(r.data, "234");
    assert.equal(r.headers["content-type"], contentHeaders["content-type"]);
    assert.equal(r.headers["content-disposition"], "attachment");
  }
  const head = await signed(new HeadObjectCommand(object));
  const privateHead = await proxy(head, "HEAD");
  assert.equal(privateHead.status, 200);
  assert.equal(privateHead.headers["content-length"], String(content.length));
  const publicHead = await proxy(publicUrl, "HEAD");
  assert.equal(publicHead.status, 200);
  assert.equal(publicHead.headers["content-length"], String(content.length));

  const oversized = await proxy(upload, "PUT", { ...contentHeaders, "content-length": content.length + 1 }, content + "0");
  assert.equal(oversized.status, 403, "Content-Length diferente do assinado");
  for (const [url, method, headers] of [
    [download, "DELETE"], [download.origin + download.pathname], [upload, "PUT", { "X-Amz-Copy-Source": "/public-objects/key" }],
    [`${download}&tagging=`], [`${privateOrigin}/`], [`${privateOrigin}/${privateBucket}/?list-type=2`],
    [`${privateOrigin}/${publicBucket}/file${download.search}`], [`${publicOrigin}/${privateBucket}/file`],
    [`${publicOrigin}/${publicBucket}/?list-type=2`], [`${publicUrl}?acl=`], [publicUrl, "PUT"],
    [`${publicOrigin}/${publicBucket}/%2F`], [`${publicOrigin}/${publicBucket}/%2e%2e/private-objects/file`],
  ]) {
    assert.equal((await proxy(url, method, headers)).status, 403, "rota proibida");
  }
  const invalid = new URL(download);
  invalid.searchParams.set("X-Amz-Signature", "a".repeat(64));
  assert.equal((await proxy(invalid)).status, 403, "SeaweedFS valida a assinatura");
  assert.equal((await proxy(`${appOrigin}/api/inngest?probe=1`, "PUT")).status, 404);
  assert.equal((await proxy(`${appOrigin}/api/inngest/`)).status, 404);
}

switch (process.argv[2]) {
  case "setup": await setup(); break;
  case "verify": await verify(); break;
  case "failure": {
    const r = await proxy(download, "GET", { Cookie: "BROWSER_COOKIE_CANARY", Authorization: "AUTH_HEADER_CANARY" });
    assert.equal(r.status, 502, "falha do upstream");
    break;
  }
  case "cookies": {
    for (const target of [download, new URL(publicUrl)]) {
      const r = await retry(async () => {
        const response = await proxy(target, "GET", { Cookie: "BROWSER_COOKIE_CANARY", Authorization: "AUTH_HEADER_CANARY", Range: "bytes=2-4" });
        assert.equal(response.status, 200);
        return response;
      });
      assert.ok(!r.headers["set-cookie"], "Set-Cookie não atravessa o proxy");
      const observed = JSON.parse(r.data);
      assert.ok(observed.host === target.host, "Host preservado");
      assert.ok(observed.uri === target.pathname + target.search, "URI e query preservadas byte a byte");
      assert.ok(observed.cookie === null && observed.authorization === null, "cabeçalhos sensíveis removidos");
      assert.equal(observed.range, "bytes=2-4");
    }
    const legacy = legacyFixtures.find((fixture) => fixture.type === "application/octet-stream");
    for (const [method, Command] of [["GET", GetObjectCommand], ["HEAD", HeadObjectCommand]]) {
      const urls = [
        `${publicOrigin}/${publicBucket}/${legacy.key}`,
        await signed(new Command({ Bucket: privateBucket, Key: legacy.key })),
      ];
      for (const url of urls) {
        const r = await proxy(url, method);
        assert.equal(r.status, 200);
        assert.equal(r.headers["content-type"], "application/octet-stream");
        assert.equal(r.headers["content-disposition"], "attachment");
        assert.equal(r.headers["x-content-type-options"], "nosniff");
      }
    }
    console.log("S3 smoke: extensão HTML com MIME genérico nos dois hosts OK");
    break;
  }
  case "rollback":
    await sites();
    assert.equal((await proxy(`${appOrigin}/api/inngest`, "PUT")).status, 404);
    for (const url of [privateOrigin, publicOrigin]) {
      await assert.rejects(proxy(url), { code: "EPROTO" });
    }
    break;
  default: throw new Error("Fase de teste desconhecida");
}
console.log(`S3 smoke: ${process.argv[2]} OK`);
