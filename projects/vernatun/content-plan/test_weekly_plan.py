"""Run with python3 -B projects/vernatun/content-plan/test_weekly_plan.py."""
import unittest

import weekly_plan as plan


class WeeklyReview(unittest.TestCase):
    cycle = "2026-W50"

    def setUp(self):
        self.item = plan.opening(dict(script="", shots=[]), self.cycle, "2026-12-11", "2026-12-31", None)
        for key in plan.DEPTS:
            self.item.update(plan.submit(self.item, self.cycle, key, "Без изменений"))
        self.proof = dict(cycle=self.cycle, responses_sha256=self.sha())
        self.export = dict(sequence=11, department_check=self.proof)
        self.view = dict(editorial=dict(plan=self.export, status="synced", conflicts=[]))
        self.item.update(self.close())

    def sha(self):
        return plan.extract(self.item)["sha256"]

    def close(self):
        return plan.close(self.item, self.view, self.cycle, self.sha(), self.export["sequence"])

    def test_manual_correction(self):
        self.item["shots"][0]["spoken"] = "Уточнение из формы"
        with self.assertRaises(SystemExit):
            self.close()
        self.proof["responses_sha256"] = self.sha()
        with self.assertRaises(SystemExit):
            self.close()
        self.export["sequence"] += 1
        self.view["editorial"]["conflicts"] = ["REL"]
        with self.assertRaises(SystemExit):
            self.close()
        self.view["editorial"]["conflicts"] = []
        self.item.update(self.close())
        self.assertEqual(self.close(), {})
        self.assertEqual(self.item["script"].count("Сверка завершена"), 1)
        self.assertIn("№12", self.item["script"])

    def test_cli_correction(self):
        self.item.update(plan.submit(self.item, self.cycle, "REL", "Уточнение"))
        self.assertIn(plan.REVIEW, self.item["script"])
        self.proof["responses_sha256"] = self.sha()
        self.export["sequence"] += 1
        self.item.update(self.close())
        self.assertNotIn(plan.REVIEW, self.item["script"])
        self.assertEqual(self.close(), {})

    def test_protect_notes(self):
        self.item["script"] += "\nЗаметка директора"
        with self.assertRaises(SystemExit):
            plan.submit(self.item, self.cycle, "CAR", "Уточнение")
        with self.assertRaises(SystemExit):
            self.close()


if __name__ == "__main__":
    unittest.main()
