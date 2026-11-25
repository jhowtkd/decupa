import { test, expect } from "./apoio/fixtures.ts";
import { espiarEscritas, lerProjeto } from "./apoio/bancada.ts";

test("busca: contador, ocorrência fora da janela, Enter/Shift+Enter, Esc e nenhuma escrita", async ({ page, semear, servidor }) => {
  const semeado = await semear("extensa");
  const alvo = semeado.alvo!;
  const id = semeado.projetos[0]!.id;
  const srv = await servidor({ raiz: semeado.raiz, variante: "studio", semMotor: true });
  const antes = await lerProjeto(srv.url, id);

  await page.goto(`${srv.url}/projects/${id}/`);
  await expect(page.locator("body")).toHaveAttribute("data-stage", "edicao");
  const escritas = espiarEscritas(page);
  const palavra = page.locator(`#texto .word[data-scene="${alvo.cena}"]`);
  await expect(page.locator("#texto .word").first()).toBeVisible();
  await expect(palavra).toHaveCount(0);

  await page.getByRole("button", { name: "Buscar" }).click();
  const caixa = page.getByRole("search");
  const campo = page.getByRole("searchbox", { name: "Buscar no texto" });
  const contador = caixa.locator(".busca-contador");
  await expect(campo).toBeFocused();

  await campo.fill(alvo.frase);
  await expect(contador).toHaveText("1 de 1");
  const farol = page.locator(`#texto .word.busca-atual[data-scene="${alvo.cena}"]`).first();
  await expect(farol).toBeVisible();
  await expect(farol).toBeInViewport();
  await expect(farol).toHaveText("farol");
  await expect(page.locator(`#texto .word.busca-atual[data-scene="${alvo.cena}"]`)).toHaveText(["farol", "amarelo"]);
  await campo.press("Enter");
  await expect(contador).toHaveText("1 de 1");
  await campo.press("Shift+Enter");
  await expect(contador).toHaveText("1 de 1");

  await campo.fill("praça");
  await expect(contador).toHaveText(/^\d+ de \d+$/);
  const [, n0, m0] = /^(\d+) de (\d+)$/.exec((await contador.textContent())!)!;
  const total = Number(m0);
  const inicial = Number(n0);
  expect(total).toBeGreaterThan(50);
  const seguinte = (n: number) => (n % total) + 1;
  const anterior = (n: number) => ((n - 2 + total) % total) + 1;
  await campo.press("Enter");
  await expect(contador).toHaveText(`${seguinte(inicial)} de ${total}`);
  await campo.press("Shift+Enter");
  await expect(contador).toHaveText(`${inicial} de ${total}`);
  await campo.press("Shift+Enter");
  await expect(contador).toHaveText(`${anterior(inicial)} de ${total}`);
  await expect(page.locator("#texto .word.busca-atual").first()).toBeInViewport();
  for (let i = 0; i < total; i++) {
    if ((await contador.textContent()) === `1 de ${total}`) break;
    await campo.press("Enter");
  }
  await expect(contador).toHaveText(`1 de ${total}`);
  await campo.press("Shift+Enter");
  await expect(contador).toHaveText(`${total} de ${total}`);

  await campo.fill("zzzzqx");
  await expect(contador).toHaveText("Nenhuma ocorrência");

  await campo.fill(alvo.frase);
  await expect(contador).toHaveText("1 de 1");
  await campo.press("Escape");
  await expect(caixa).toBeHidden();
  await expect(page.locator("#texto .word.busca, #texto .word.busca-atual")).toHaveCount(0);
  await expect(page.locator(`#texto .word[data-scene="${alvo.cena}"]`, { hasText: /^farol$/ })).toBeFocused();

  expect(escritas).toEqual([]);
  expect((await lerProjeto(srv.url, id)).revision).toBe(antes.revision);
});
