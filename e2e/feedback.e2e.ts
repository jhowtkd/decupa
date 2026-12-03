import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { test, expect } from "./apoio/fixtures.ts";
import { sha256Arquivo } from "./apoio/bancada.ts";
import { REPO } from "./apoio/servidor.ts";

test("janela do Resolve: mantém o trecho, a revisão e o texto quando precisa reenviar", async ({ page }) => {
  const url = "http://127.0.0.1:7788/janela-de-teste/";
  const janela = await readFile(join(REPO, "scripts/davinci-janela.html"), "utf8");
  const item = { id: "a:s2", fonte: "a", sha256: "a".repeat(64), inicio: 5, fim: 11.5, texto: "Fala retirada.", fica: false };
  const estado = {
    fase: "cortes", projeto: "Entrevista E2E", conta: { nome: "Editora" },
    trabalho: { id: "entrevista-e2e", revisao: 3 }, midias: [{ nome: "entrevista.mp4", segundos: 24 }],
    cortes: { antes: 24, depois: 18, cortes: 2, faixa: [], falas: [item] },
  };
  const envios: unknown[] = [];
  await page.route(`${url}**`, async (route) => {
    const path = route.request().url().slice(url.length);
    if (path === "") return route.fulfill({ contentType: "text/html", body: janela });
    if (path === "estado") return route.fulfill({ json: estado });
    expect(path).toBe("feedback");
    envios.push(route.request().postDataJSON());
    if (envios.length === 1) {
      estado.trabalho = { id: "entrevista-e2e", revisao: 4 };
      return route.fulfill({ status: 400, json: { error: "O servidor está fora do ar. Tente novamente." } });
    }
    await route.fulfill({ json: {} });
  });

  await page.goto(url);
  await page.getByRole("button", { name: "Enviar feedback sobre este trecho" }).click();
  await expect(page.getByText("Sobre este trecho, que saiu:")).toBeVisible();
  await expect(page.getByLabel("O que aconteceu?")).toHaveValue("corte");
  const campo = page.getByLabel("Descreva o que aconteceu");
  await campo.fill("O trecho explica o que vem depois.");
  const enviar = page.getByRole("button", { name: "Enviar feedback", exact: true });
  await enviar.click();
  await expect(page.getByRole("alert")).toHaveText("O servidor está fora do ar. Tente novamente.");
  await expect(campo).toHaveValue("O trecho explica o que vem depois.");
  await enviar.click();
  await expect(page.getByRole("status")).toHaveText(/Feedback enviado/);
  const esperado = { tipo: "corte", texto: "O trecho explica o que vem depois.", item, contexto: {
    tela: "cortes", projetoResolve: "Entrevista E2E", trabalho: { id: "entrevista-e2e", revisao: 3 }, midias: estado.midias,
  } };
  expect(envios).toEqual([esperado, esperado]);
});

test("feedback: o relato do plugin aparece na lista da equipe como texto, sai em JSON e é marcado como tratado", async ({ page, semear, servidor }) => {
  const senha = randomUUID();
  const semeado = await semear("jornada");
  const srv = await servidor({ raiz: semeado.raiz, variante: "studio", senha });
  const id = semeado.projetos[0]!.id;
  const sha256 = await sha256Arquivo(join(dirname(semeado.raiz), "midia", "entrevista.mp4"));
  const texto = 'Esse trecho devia ter ficado. <img src=x onerror="document.title=1">';
  const relato = {
    tipo: "corte", texto,
    item: { id: "a:s2", fonte: "a", inicio: 5, fim: 11.5, texto: "<b>fala apontada</b>", fica: false },
    contexto: {
      versoes: { plugin: "helper 0123456789ab, janela ba9876543210", resolve: "DaVinci Resolve Studio 21.2.0", sistema: "macOS-15.1-arm64" },
      tela: "cortes", projetoResolve: "Entrevista E2E", trabalho: { id, revisao: 0 }, midias: [{ nome: "entrevista.mp4", segundos: 24 }],
    },
  };
  expect((await page.request.post(`${srv.url}/api/feedback`, { data: relato })).status()).toBe(401);

  await page.goto(`${srv.url}/`);
  await page.getByLabel("Nome de exibição").fill("Pessoa E2E");
  await page.getByLabel("Senha").fill(senha);
  await page.getByRole("button", { name: "Entrar" }).click();
  await expect(page).toHaveURL(`${srv.url}/`);
  expect((await page.request.post(`${srv.url}/api/feedback`, { data: relato })).status()).toBe(201);

  await page.getByRole("link", { name: "Feedback" }).click();
  await expect(page.getByRole("heading", { name: "Feedback dos editores" })).toBeVisible();
  const cartao = page.locator("#list article");
  await expect(cartao).toHaveCount(1);
  await expect(cartao.locator(".text")).toHaveText(texto);
  await expect(cartao.locator("blockquote")).toHaveText("Trecho que saiu · entrevista.mp4 · 5 s a 11,5 s: <b>fala apontada</b>");
  await expect(cartao.locator("img, b")).toHaveCount(0);
  await expect(page).toHaveTitle("Feedback · Decupa");
  await expect(cartao.locator(".meta")).toContainText("Corte");
  await expect(cartao.locator(".meta")).toContainText("Pessoa E2E");
  await expect(cartao.locator("dl")).toContainText("DaVinci Resolve Studio 21.2.0");
  await expect(cartao.getByRole("link", { name: id })).toHaveAttribute("href", `/projects/${id}/`);
  await expect(page.locator("#status")).toHaveText("1 em aberto de 1.");

  const [download] = await Promise.all([page.waitForEvent("download"), cartao.getByRole("link", { name: "Baixar JSON" }).click()]);
  expect(download.suggestedFilename()).toMatch(/^feedback-\d{8}T\d{9}Z-[0-9a-f]{8}\.json$/);
  const baixado = JSON.parse(await readFile(await download.path(), "utf8")) as {
    texto: string; item: { id: string; sha256: string };
    plano: { revision: number; assembly: { sources: { id: string; sha256: string }[]; tracks: { clips: { sourceId: string; sourceStartSeconds: number }[] }[] } };
  };
  expect([baixado.texto, baixado.item.id, baixado.item.sha256, baixado.plano.revision]).toEqual([texto, "a:s2", sha256, 0]);
  expect(baixado.plano.assembly.sources.find((fonte) => fonte.id === "a")?.sha256).toBe(sha256);
  expect(baixado.plano.assembly.tracks.flatMap((faixa) => faixa.clips).some((corte) => corte.sourceId === "a")).toBe(true);

  await cartao.getByRole("button", { name: "Marcar como tratado" }).click();
  await expect(cartao.locator(".state")).toContainText("Tratado por Pessoa E2E");
  await expect(page.locator("#status")).toHaveText("0 em aberto de 1.");
  await page.reload();
  await expect(cartao.getByRole("button", { name: "Reabrir" })).toBeVisible();
});
