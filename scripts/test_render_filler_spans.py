#!/usr/bin/env python3
"""Unittest do corte de cacoetes por palavra no motor (`drop_filler_spans`).

O nome segue `test_render_*.py` só para entrar no passo "testes Python do
render" do CI, que já prepara o motor com `node scripts/setup.mjs --engine-only`.
Importa o motor via VE_PLUGIN_ROOT (default: work/video-agent-kit-plugin) e roda
`condense_index`/`condense_plan` de verdade sobre um vídeo sintético de 12 s,
com silêncio entre as três frases:

    u001 0.2–2.6  "Bom dia, pessoal hã vamos começar hoje."   hã  1.45–1.75
    u002 3.5–6.0  "A gente precisa de hum atenção total agora."  hum 4.60–4.90
    u003 7.0–9.6  "Isso é tudo por hoje pessoal."

`_measure_filler_spans` é o helper novo e só existe no motor com o patch. Ele é
buscado dentro do teste (não no import) para que, contra um motor sem o patch,
os testes de integração rodem e falhem pelo comportamento, e os do helper
falhem dizendo que o trecho falta, em vez de o arquivo todo parar no import.
"""
from __future__ import annotations

import json
import math
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[1]
PLUGIN_ROOT = Path(os.environ.get("VE_PLUGIN_ROOT", REPO_ROOT / "work" / "video-agent-kit-plugin"))
sys.path.insert(0, str(PLUGIN_ROOT / "mcp"))

import ve_tools.condense as condense_module  # noqa: E402
from ve_tools.condense import condense_index, condense_plan  # noqa: E402
from ve_tools.run_context import RunContext  # noqa: E402


def _w(text, start, end):
    return {"text": text, "start": start, "end": end, "confidence": 1}


TRANSCRIPT = {"segments": [
    {"start": 0.2, "end": 2.6, "text": "Bom dia, pessoal hã vamos começar hoje.", "words": [
        _w("Bom", 0.2, 0.5), _w("dia,", 0.55, 0.9), _w("pessoal", 0.95, 1.4), _w("hã", 1.45, 1.75),
        _w("vamos", 1.8, 2.1), _w("começar", 2.15, 2.45), _w("hoje.", 2.5, 2.6)]},
    {"start": 3.5, "end": 6.0, "text": "A gente precisa de hum atenção total agora.", "words": [
        _w("A", 3.5, 3.6), _w("gente", 3.65, 3.95), _w("precisa", 4.0, 4.4), _w("de", 4.45, 4.55),
        _w("hum", 4.6, 4.9), _w("atenção", 4.95, 5.4), _w("total", 5.45, 5.7), _w("agora.", 5.75, 6.0)]},
    {"start": 7.0, "end": 9.6, "text": "Isso é tudo por hoje pessoal.", "words": [
        _w("Isso", 7.0, 7.3), _w("é", 7.35, 7.45), _w("tudo", 7.5, 7.9), _w("por", 7.95, 8.2),
        _w("hoje", 8.25, 8.8), _w("pessoal.", 8.85, 9.6)]},
]}


def span(start, end, unit, candidate_id, phrase="hã"):
    return {"start": start, "end": end, "unit": unit, "phrase": phrase, "rule": "teste",
            "category": "hesitation", "candidate_id": candidate_id, "word_ids": [f"{unit}:w"]}


HA = span(1.45, 1.75, "u001", "c-ha")
HUM = span(4.6, 4.9, "u002", "c-hum", "hum")


@unittest.skipUnless(shutil.which("ffmpeg"), "ffmpeg ausente")
class DropFillerSpansTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory()
        cls.dir = Path(cls.tmp.name)
        cls.previous = os.environ.get("CLAUDE_PROJECT_DIR")
        os.environ["CLAUDE_PROJECT_DIR"] = str(cls.dir)
        silence = "between(t,2.65,3.45)+between(t,6.05,6.95)+between(t,9.65,12)"
        subprocess.run([
            "ffmpeg", "-v", "error", "-y",
            "-f", "lavfi", "-i", "testsrc=size=160x90:rate=10:duration=12",
            "-f", "lavfi", "-i", "sine=frequency=440:duration=12",
            "-af", f"volume=enable='{silence}':volume=0",
            "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest",
            str(cls.dir / "video.mp4"),
        ], check=True)
        (cls.dir / "transcript.json").write_text(json.dumps(TRANSCRIPT), encoding="utf-8")
        result = condense_index({
            "video_path": "video.mp4", "transcript_path": "transcript.json", "visual_survey": False,
        }, RunContext(session_kind="cli"))
        assert not result.text.lstrip().startswith("[ERROR]"), result.text
        cls.index_path = cls.dir / "out" / "speech_index.json"
        cls.index_text = cls.index_path.read_text(encoding="utf-8")

    @classmethod
    def tearDownClass(cls):
        if cls.previous is None:
            os.environ.pop("CLAUDE_PROJECT_DIR", None)
        else:
            os.environ["CLAUDE_PROJECT_DIR"] = cls.previous
        cls.tmp.cleanup()

    def setUp(self):
        self.index_path.write_text(self.index_text, encoding="utf-8")

    def plan(self, keep=("u001-u003",), **extra):
        result = condense_plan({"video_path": "video.mp4", "keep": list(keep), **extra}, RunContext(session_kind="cli"))
        if result.text.lstrip().startswith("[ERROR]"):
            return result.text, None
        return result.text, json.loads((self.dir / "out" / "condense_plan.json").read_text(encoding="utf-8"))

    def covered(self, plan, moment):
        return any(c["start"] < moment < c["end"] for c in plan["clips"])

    # --- spans aplicados -------------------------------------------------

    def test_spans_aplicados_tiram_so_os_intervalos_pedidos(self):
        _, plan = self.plan(drop_filler_spans=[HA, HUM])
        removed = plan["removed"]
        self.assertEqual(plan["options"]["drop_fillers"], "spans")
        self.assertEqual([i["candidate_id"] for i in removed["filler_items"]], ["c-ha", "c-hum"])
        self.assertEqual(removed["filler_skipped"], [])
        self.assertEqual(removed["filler_count"], 2)
        self.assertAlmostEqual(removed["filler_seconds"], 0.6, places=2)
        for item, (a, b) in zip(removed["filler_items"], [(1.45, 1.75), (4.6, 4.9)]):
            self.assertEqual(len(item["removed"]), 1)
            self.assertAlmostEqual(item["removed"][0]["start"], a, places=2)
            self.assertAlmostEqual(item["removed"][0]["end"], b, places=2)
            self.assertEqual({"category", "rule", "unit", "phrase", "word_ids"} <= set(item), True)
        self.assertFalse(self.covered(plan, 1.6))
        self.assertFalse(self.covered(plan, 4.75))
        self.assertTrue(self.covered(plan, 1.2) and self.covered(plan, 2.0) and self.covered(plan, 5.2))
        fillers = [j for j in plan["joins"] if j.get("kind") == "filler"]
        self.assertEqual([(j["source_out"], j["source_in"]) for j in fillers], [(1.45, 1.75), (4.6, 4.9)])

    def test_apenas_um_span_preserva_o_outro_cacoete(self):
        _, plan = self.plan(drop_filler_spans=[HUM])
        self.assertTrue(self.covered(plan, 1.6), "o hã não foi pedido e deve ficar")
        self.assertFalse(self.covered(plan, 4.75))

    # --- vazio -----------------------------------------------------------

    def test_lista_vazia_preserva_toda_palavra_e_nao_cai_no_lexico(self):
        _, hard = self.plan(drop_fillers="hard")
        self.assertFalse(self.covered(hard, 1.6), "controle: o léxico corta o hã")
        _, plan = self.plan(drop_filler_spans=[])
        self.assertEqual(plan["removed"]["filler_items"], [])
        self.assertEqual(plan["removed"]["filler_skipped"], [])
        self.assertEqual(plan["removed"]["filler_count"], 0)
        self.assertEqual(plan["removed"]["filler_seconds"], 0.0)
        self.assertTrue(self.covered(plan, 1.6) and self.covered(plan, 4.75))
        self.assertNotIn("filler", [j.get("kind") for j in plan["joins"]])

    def test_lista_vazia_funciona_com_indice_sem_tempo_por_palavra(self):
        index = json.loads(self.index_text)
        index["timing_source"] = "segment_timestamps"
        self.index_path.write_text(json.dumps(index), encoding="utf-8")
        _, plan = self.plan(drop_filler_spans=[])
        self.assertEqual(plan["removed"]["filler_items"], [])

    def test_sem_o_argumento_o_comportamento_legado_nao_muda(self):
        _, plan = self.plan()
        self.assertNotIn("filler_items", plan["removed"])
        self.assertEqual(plan["options"]["drop_fillers"], "off")
        _, hard = self.plan(drop_fillers="hard")
        self.assertEqual(hard["options"]["drop_fillers"], "hard")
        self.assertNotIn("filler_items", hard["removed"])
        _, none = self.plan(drop_filler_spans=None)
        self.assertNotIn("filler_items", none["removed"])

    # --- sobrepostos -----------------------------------------------------

    def test_spans_sobrepostos_nao_duplicam_segundos_nem_criam_clipe_fantasma(self):
        a, b = span(1.45, 1.65, "u001", "c-a"), span(1.55, 1.75, "u001", "c-b")
        _, plan = self.plan(drop_filler_spans=[a, b])
        removed = plan["removed"]
        self.assertEqual(removed["filler_count"], 2)
        self.assertAlmostEqual(removed["filler_seconds"], 0.3, places=2)
        self.assertFalse(self.covered(plan, 1.6))
        self.assertTrue(self.covered(plan, 1.3) and self.covered(plan, 1.9))
        self.assertEqual(len([c for c in plan["clips"] if c["start"] < 1.8 and c["end"] > 1.4]), 2)

    def test_span_duplicado_corta_uma_vez(self):
        _, plan = self.plan(drop_filler_spans=[HA, dict(HA)])
        self.assertAlmostEqual(plan["removed"]["filler_seconds"], 0.3, places=2)
        self.assertEqual(len([j for j in plan["joins"] if j.get("kind") == "filler"]), 1)

    # --- fora do intervalo -----------------------------------------------

    def test_unidade_fora_do_keep_list_e_recusada_com_motivo(self):
        _, plan = self.plan(keep=("u002-u003",), drop_filler_spans=[HA, HUM])
        self.assertEqual(plan["removed"]["filler_skipped"], [{"candidate_id": "c-ha", "reason": "unit_not_kept"}])
        self.assertEqual([i["candidate_id"] for i in plan["removed"]["filler_items"]], ["c-hum"])
        self.assertEqual(plan["removed"]["filler_count"], 1)

    def test_intervalo_fora_da_unidade_declarada_e_recusado(self):
        stray = span(5.0, 5.3, "u001", "c-stray")
        _, plan = self.plan(drop_filler_spans=[stray])
        self.assertEqual(plan["removed"]["filler_skipped"], [{"candidate_id": "c-stray", "reason": "outside_unit"}])
        self.assertEqual(plan["removed"]["filler_items"], [])
        self.assertTrue(self.covered(plan, 5.1), "nada foi cortado")

    def test_faixa_explicita_de_tempo_que_termina_dentro_do_cacoete_recusa_o_span(self):
        _, plan = self.plan(keep=({"start": 0.2, "end": 1.5},), drop_filler_spans=[HA])
        self.assertEqual(plan["removed"]["filler_skipped"], [{"candidate_id": "c-ha", "reason": "outside_kept_span"}])
        self.assertEqual(plan["removed"]["filler_items"], [])

    def test_menos_de_60_ms_nao_vira_corte(self):
        _, plan = self.plan(drop_filler_spans=[span(1.45, 1.49, "u001", "c-click")])
        self.assertEqual(plan["removed"]["filler_skipped"], [{"candidate_id": "c-click", "reason": "below_min_duration"}])
        self.assertTrue(self.covered(plan, 1.47))

    # --- fronteira de unidade --------------------------------------------

    def test_span_na_borda_da_unidade_e_aplicado_inclusive_com_erro_de_arredondamento(self):
        first = span(0.2, 0.5, "u001", "c-first", "Bom")
        last = span(2.5, 2.6004, "u001", "c-last", "hoje.")  # 0,4 ms além do fim da unidade
        _, plan = self.plan(keep=("u001",), drop_filler_spans=[first, last])
        self.assertEqual(plan["removed"]["filler_skipped"], [])
        by_id = {i["candidate_id"]: i["removed"] for i in plan["removed"]["filler_items"]}
        self.assertEqual(set(by_id), {"c-first", "c-last"})
        self.assertAlmostEqual(by_id["c-first"][0]["start"], 0.2, places=2)
        self.assertLessEqual(by_id["c-last"][-1]["end"], 2.6 + 1e-6, "o corte não passa do fim da unidade")
        self.assertFalse(self.covered(plan, 0.35))

    def test_span_nao_atravessa_a_fronteira_entre_unidades(self):
        straddle = span(2.4, 3.6, "u001", "c-straddle")
        _, plan = self.plan(drop_filler_spans=[straddle])
        self.assertEqual(plan["removed"]["filler_skipped"], [{"candidate_id": "c-straddle", "reason": "outside_unit"}])

    # --- entrada inválida ------------------------------------------------

    def test_entrada_invalida_e_erro_e_nao_plano_silencioso(self):
        cases = {
            "lista": ({"start": 1, "end": 2}, "must be a list"),
            "item": ([1], "must be an object"),
            "fim<=inicio": ([span(2, 2, "u001", "c")], "need 0 <= start < end"),
            "negativo": ([span(-1, 2, "u001", "c")], "need 0 <= start < end"),
            "nan": ([span(float("nan"), 2, "u001", "c")], "finite numbers"),
            "bool": ([span(True, 2, "u001", "c")], "finite numbers"),
            "texto": ([span("1", 2, "u001", "c")], "finite numbers"),
            "unidade": ([span(1, 2, "u999", "c")], "unknown unit"),
            "sem unidade": ([{"start": 1, "end": 2, "candidate_id": "c"}], "unknown unit"),
            "sem id": ([{"start": 1, "end": 2, "unit": "u001"}], "candidate_id"),
        }
        for name, (value, message) in cases.items():
            with self.subTest(name):
                text, plan = self.plan(drop_filler_spans=value)
                self.assertIsNone(plan)
                self.assertTrue(text.startswith("[ERROR]") and message in text, text)

    def test_spans_e_drop_fillers_sao_excludentes(self):
        text, plan = self.plan(drop_fillers="hard", drop_filler_spans=[HA])
        self.assertIsNone(plan)
        self.assertIn("mutually exclusive", text)
        _, ok = self.plan(drop_fillers=False, drop_filler_spans=[HA])
        self.assertIsNotNone(ok)

    def test_span_com_indice_sem_tempo_por_palavra_e_recusado(self):
        index = json.loads(self.index_text)
        index["timing_source"] = "segment_timestamps"
        self.index_path.write_text(json.dumps(index), encoding="utf-8")
        text, plan = self.plan(drop_filler_spans=[HA])
        self.assertIsNone(plan)
        self.assertIn("word-level timestamps", text)

    def test_unidade_aceita_maiusculas_como_o_keep_list(self):
        _, plan = self.plan(drop_filler_spans=[span(1.45, 1.75, "U001", "c-up")])
        self.assertEqual([i["candidate_id"] for i in plan["removed"]["filler_items"]], ["c-up"])


class MeasureFillerSpansTest(unittest.TestCase):
    """O que a tela revisa são os intervalos medidos nos clipes finais."""

    def measure(self, removed, clips):
        helper = getattr(condense_module, "_measure_filler_spans", None)
        self.assertIsNotNone(
            helper, "o motor não tem _measure_filler_spans: falta o trecho drop_filler_spans do local-engine.patch")
        helper(removed, clips)

    @staticmethod
    def removed(*intervals):
        items = [{"candidate_id": f"c{i}", "phrase": f"p{i}", "removed": [{"start": a, "end": b}]}
                 for i, (a, b) in enumerate(intervals)]
        return {"filler_items": items, "filler_skipped": [], "filler_count": len(items), "filler_seconds": 0.0,
                "filler_phrases": []}

    def test_clipes_que_voltam_a_cobrir_parte_do_corte_encolhem_o_intervalo(self):
        removed = self.removed((1.0, 1.4))
        self.measure(removed, [{"start": 0.0, "end": 1.1}, {"start": 1.3, "end": 3.0}])
        self.assertEqual(removed["filler_items"][0]["removed"], [{"start": 1.1, "end": 1.3}])
        self.assertAlmostEqual(removed["filler_seconds"], 0.2, places=3)
        self.assertEqual(removed["filler_skipped"], [])

    def test_corte_totalmente_recoberto_vira_recusa_com_motivo(self):
        removed = self.removed((1.0, 1.4), (2.0, 2.3))
        self.measure(removed, [{"start": 0.0, "end": 1.5}, {"start": 1.9, "end": 2.2}, {"start": 2.2, "end": 4.0}])
        self.assertEqual(removed["filler_items"], [])
        self.assertEqual(removed["filler_skipped"], [
            {"candidate_id": "c0", "reason": "restored_by_clip_edges"},
            {"candidate_id": "c1", "reason": "restored_by_clip_edges"},
        ])
        self.assertEqual((removed["filler_count"], removed["filler_seconds"], removed["filler_phrases"]), (0, 0.0, []))

    def test_clipe_no_meio_do_corte_gera_dois_intervalos(self):
        removed = self.removed((1.0, 2.0))
        self.measure(removed, [{"start": 0.0, "end": 1.0}, {"start": 1.4, "end": 1.6}, {"start": 2.0, "end": 3.0}])
        self.assertEqual(removed["filler_items"][0]["removed"],
                         [{"start": 1.0, "end": 1.4}, {"start": 1.6, "end": 2.0}])
        self.assertTrue(math.isclose(removed["filler_seconds"], 0.8, abs_tol=1e-6))

    def test_segundos_nao_duplicam_cortes_sobrepostos(self):
        removed = self.removed((1.0, 1.3), (1.2, 1.4))
        self.measure(removed, [{"start": 0.0, "end": 1.0}, {"start": 1.4, "end": 2.0}])
        self.assertEqual(removed["filler_count"], 2)
        self.assertAlmostEqual(removed["filler_seconds"], 0.4, places=3)


if __name__ == "__main__":
    unittest.main()
