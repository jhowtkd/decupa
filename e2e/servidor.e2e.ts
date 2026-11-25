import { test, expect } from "./apoio/fixtures.ts";

function vivo(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (erro) {
    return (erro as NodeJS.ErrnoException).code === "EPERM";
  }
}

test("parar encerra o grupo do servidor, inclusive travado", async ({ semear, servidor }) => {
  test.skip(process.platform === "win32", "grupo de processos é coisa do POSIX");
  const semeado = await semear("fila", 1);
  const srv = await servidor({ raiz: semeado.raiz, variante: "studio" });

  const pid = srv.pid!;
  expect(vivo(-pid)).toBe(true);
  await srv.parar();
  expect(vivo(pid)).toBe(false);
  expect(vivo(-pid)).toBe(false);

  await srv.subir();
  const travado = srv.pid!;
  expect(travado).not.toBe(pid);
  process.kill(travado, "SIGSTOP");
  await srv.parar(1000);
  expect(vivo(travado)).toBe(false);
  expect(vivo(-travado)).toBe(false);
});
