import unittest
from unittest.mock import patch
from scene_search import scene_note
from insert_material import make_insert
from test_reference_chat import store


class SceneTests(unittest.TestCase):
    def test_scene_separate_from_general_stock(self):
        page = ''.join('{"videoRenderer":{"videoId":"'+uid+'"}}' for uid in
                       ["12345678_-a", "12345678_-a", "12&bad", "12345678_-b", "12345678_-c", "12345678_-d"])
        with patch("scene_search.read_results",return_value=page) as read, patch("insert_material.commons_clips") as stock:
            material, note = make_insert(None, {"mode":"scene","query":"Gondor calls for aid"}, lambda:None,
                                         message="Найди вставку Gondor calls for aid и добавь к первой сцене")
            self.assertIsNone(material)
            self.assertEqual(note.count("watch?v="),3)
            self.assertIn("не добавлена", note)
            read.assert_called_once_with("https://www.youtube.com/results?search_query=Gondor+calls+for+aid")
            stock.assert_not_called()

    @patch("scene_search.read_results",side_effect=TimeoutError)
    def test_search_failure_is_nonfatal_and_no_file_data_sent(self, read):
        for private in ["https://example.org/movie", "secret phrase", "IMG_1234.mov", "79001234567", "mail"]:
            self.assertNotIn("https",scene_note(private,"Найди https://example.org/movie или mail@site.com", lambda:None))
        read.assert_not_called()
        self.assertIn("Поиск на YouTube",scene_note("Кино", "Найди Кино",lambda:None))

    def test_commands(self):
        for message in ["Сделай монтаж", "Я просил смонтировать рилс", "собери итоговое видео", "хочу смонтировать рилс"]:
            self.assertTrue(store.requests_rough_cut(message),message)
        for message in ["Не хочу монтировать", "я не просил смонтировать рилс", "как я просил смонтировать?",
                        "что значит «сделай монтаж»?", "не делай монтаж", "пока не монтируй", "Как сделать монтаж?"]:
            self.assertFalse(store.requests_rough_cut(message),message)

    def test_cut_sheet_uses_only_unambiguous_local_video_and_exact_timings(self):
        from cut_sheet import exact_cut
        from runtime import Failure
        a = {"role":"video","id":"a","name":"one.mov","metadata":{"duration":12}}
        b = {**a,"name":"two.mp4","id":"b"}
        cmd = "Смонтируй по монтажному листу\n"
        self.assertTrue(store.requests_rough_cut(cmd))
        self.assertIsNone(exact_cut("Смонтируй как в сценарии",[a,b]))
        cut = exact_cut(cmd+"two.mp4 | 9,1 | 10\none.mov | 0 | 1.2\nХук | 0 | 1 | Текст\nТитр | 1 | 2.1 | Финиш",[a,b])
        self.assertEqual([c["assetId"] for c in cut["edit"]["clips"]],["b","a"])
        self.assertEqual(cut["edit"]["captions"][0]["end"],2.1)
        for assets, line in [([a,a],"one.mov|0|1"),([{**a,"role":"reference"}],"one.mov|0|1"),
                             ([a],"one.mov|0|13"),([a],"one.mov|nan|5"),([a],"one.mov|0|1\nХук|0|2|Ой")]:
            with self.assertRaises(Failure):
                exact_cut(cmd+line, assets)

    def test_exact_sheet_stages_only_selected_video_once(self):
        from pathlib import Path
        from tempfile import TemporaryDirectory
        from production import stage_assets
        from runtime import Failure
        originals = [{"id":key,"role":"footage","mime":"video/mp4","name":key+".mp4",
                      "metadata":{"duration":13.56}} for key in ("large","selected")]
        ctx = {"assets":originals,"chatBuild":[],"notes":"Смонтируй по монтажному листу\nselected.mp4 | 0 | 4\nselected.mp4 | 6 | 7"}
        job = {"type":"reel_rough_cut","assetIds":["large","selected"],"context":ctx,"cardId":"test"}
        with TemporaryDirectory() as tmp, patch("production.hydrate_asset") as hydrate:
            def stage():
                return stage_assets(Path(tmp), job, Path(tmp), lambda:None)
            self.assertEqual([item["id"] for item in stage()], ["selected"])
            self.assertEqual(hydrate.call_count, 1)
            self.assertEqual(hydrate.call_args.args[2],originals[1])
            hydrate.reset_mock()
            originals[0]["name"] = "selected.mp4"
            with self.assertRaises(Failure):
                stage()
            hydrate.assert_not_called()
            ctx["notes"]="Смонтируй рилс"
            self.assertEqual(len(stage()),2)
            self.assertEqual(hydrate.call_count, 2)

class RussianTests(unittest.TestCase):
    def test_spoken_dialogue(self):
        from dialogue_scene import request, windows
        msg = 'Найди отрывок из фильма на русском с репликами «Гондор зовёт на помощь!» и «И Рохан явится!»'
        q=request(msg)
        self.assertEqual(len(q),2)
        seg=[dict(text='Гондор зовет на помощь.',start=1,end=3),dict(text='И Рохан явится.',start=9,end=11)]
        self.assertEqual(windows(seg,q,14),[(.92,3.1),(8.92,11.1)])
        self.assertFalse(windows(seg[:1],q,14))
        self.assertFalse(windows(seg[::-1],q,14))
        self.assertFalse(request('Если '+msg))
        self.assertFalse(request('Найди сцену на русском «IMG_1234.mp4»'))
        self.assertFalse(windows([dict(text='Gondor calls for aid',start=0,end=2)],q,14))

    def test_audio_and_center(self):
        from cut_sheet import exact_cut
        from runtime import Failure
        cmd="Смонтируй по монтажному листу\na.mov|0|3|без звука\nМузыка|0|2|b.wav\nХук Уикенд по центру|0|2|👩: Это\\nпример"
        assets=[dict(role='video',name='a.mov',id='a',metadata={'duration':4}),dict(role='music',name='b.wav',id='b',rights='draft')]
        edit=exact_cut(cmd,assets)['edit']
        self.assertTrue(edit['clips'][0]['mute'])
        self.assertEqual(edit['music']['end'],2)
        self.assertTrue(edit['hook']['center'])
        self.assertEqual(edit['hook']['text'],'👩: Это\nпример')
        for bad in [cmd+'\nМузыка|1|3|b.wav',cmd.replace('|2|b.wav','|4|b.wav'),cmd.replace('b.wav','missing')]:
            with self.assertRaises(Failure):
                exact_cut(bad,assets)

    def test_bounded_source_review(self):
        from dialogue_scene import check_range
        url="https://rutube.ru/video/"+"b"*32+"/"
        self.assertIsNone(check_range("для сверки с 118 по 147"))
        self.assertIsNone(check_range(url+" для сверки с 1 по 147"))
        self.assertEqual(check_range(url+" для сверки с 118 по 147"), (118,147))

    def test_focus(self):
        from cut_sheet import exact_cut
        a=dict(name="scene.mp4",id="1",role="video",metadata={"duration":15})
        sheet=exact_cut("Смонтируй по монтажному листу\nscene.mp4 | 2 | 4 | центр 43%",[a])
        self.assertEqual(sheet["edit"]["clips"][0]["focusX"],.43)
