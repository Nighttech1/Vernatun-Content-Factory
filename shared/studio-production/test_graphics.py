"""Pipeline integration with synthetic approved copy/assets and the actual local compositors."""
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest
import uuid

HERE=Path(__file__).resolve().parent
sys.path.insert(0,str(HERE.parent/'studio-worker'))
from graphics_jobs import execute_graphics
from runtime import Failure
import graphics

CHROME=Path(os.environ.get('STUDIO_GRAPHICS_TEST_CHROMIUM','/usr/bin/chromium'))
PYTHON=Path(os.environ.get('STUDIO_GRAPHICS_TEST_PYTHON','/opt/vernatun-media/engines/graphics/bin/python3'))
NODE=os.environ.get('STUDIO_GRAPHICS_TEST_NODE','node')


class StudioGraphics(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root=Path(self.tmp.name)
        self.history=[]
        self.card=str(uuid.uuid4())

    def record(self, kind, result):
        job_id=str(uuid.uuid4())
        row={'jobId':job_id,'type':kind,'result':result}
        self.history.append(row)
        return row

    def step(self, fmt, stage, inference, *, count=0, confirmed=True):
        from PIL import Image, ImageDraw
        work=self.root/str(uuid.uuid4())
        inputs=work/'inputs'; inputs.mkdir(parents=True)
        output=work/'output'; output.mkdir()
        assets=[]
        for n in range(count):
            aid=str(uuid.uuid4())
            im=Image.new('RGB',(1080,1350),(220,210,180+n))
            ImageDraw.Draw(im).text((100,300),'TEST '+str(n+1),fill='black')
            im.save(inputs/aid,format='PNG')
            assets.append({'id':aid,'role':'background','metadata':{'width':1080,'height':1350}})
        job={'type':stage,'cardId':self.card,'assetIds':[a['id'] for a in assets],
             'context':{'formatId':fmt,'title':'Техническая проверка V-202611-CAR-99',
                        'approvedJobIds':[r['jobId'] for r in self.history] if confirmed else []}}

        # The production dispatcher runs this fixed command inside bwrap. Render the
        # exact same trusted files here, using this test's explicit offline browser.
        def render(args, directory, guard, timeout):
            self.assertEqual(Path(args[1]), HERE/'graphics.py')
            plan=json.loads((directory/'graphics-plan.json').read_text())
            with tempfile.TemporaryDirectory(dir=output) as temp:
                if args[-1]=='single':
                    graphics.single(output,Path(temp),plan['tone'],plan['poster'],CHROME,PYTHON)
                elif args[-1]=='carousel':
                    graphics.carousel(output,Path(temp),plan,CHROME,PYTHON)
                else:
                    self.fail('Unexpected renderer')
        result=execute_graphics(self.root,job,work,assets,self.history,inference,lambda:None,lambda _:[],render)
        verdict=json.loads(subprocess.check_output([NODE,HERE/'worker-contract.mjs','validate'],cwd=work,
            input=json.dumps({'job':job,'result':result}).encode()))
        self.assertEqual(verdict,{'ok':True})
        row=self.record(stage,result)
        published=self.root/'jobs'/row['jobId']/'output'
        published.mkdir(parents=True)
        for asset in result['artifacts']:
            shutil.copyfile(output/asset['path'],published/asset['path'])
        return result,published

    def design_response(self, expected):
        def inference(_,images):
            self.assertEqual(len(images),expected)
            self.assertTrue(all(f.read_bytes().startswith(b'\x89PNG') for f in images))
            data={'artVerdict':'ACCEPT','evidence':'Проверено на тестовом изображении.'}
            if expected==1:data['tone']='dark'
            return {'data':data}
        return inference

    def review_response(self, _, images):
        self.assertTrue(all(f.read_bytes().startswith(b'\x89PNG') for f in images))
        return {'data':{'artVerdict':'ACCEPT','editorVerdict':'ACCEPT','evidence':'Тестовый визуальный проход.'}}

    def test_markdown_export_verified_against_body(self):
        for fmt,stem in [('site-articles','seo'),('tg-articles','tg')]:
            with self.subTest(format=fmt):
                data={'title':'Знакомство','body':'Первый урок — открытая встреча.','cta':'Запишитесь','sources':[]}
                if stem=='seo':data.update(description='Встреча',slug='intro',internalLinks=[])
                _,published=self.step(fmt,stem+'_draft',lambda _:{'data':data})
                self.assertIn(data['body'],(published/'article.md').read_text())

    def test_refuses_unapproved_backgrounds(self):
        self.step('posters','posters_design',self.design_response(1),count=1)
        with self.assertRaises(Failure):
            self.step('posters','posters_bake',None,confirmed=False)

    @unittest.skipUnless(CHROME.is_file() and PYTHON.is_file(),'Set STUDIO_GRAPHICS_TEST_CHROMIUM and STUDIO_GRAPHICS_TEST_PYTHON')
    def test_single_image_gateways(self):
        for fmt in ('posters','word-cards','aesthetic-graphics'):
            stem=fmt.replace('-','_')
            with self.subTest(format=fmt):
                self.step(fmt,stem+'_design',self.design_response(1),count=1)
                _,published=self.step(fmt,stem+'_bake',None)
                self.assertTrue((published/'composition.html').is_file())
                self.assertEqual(json.loads((published/'graphics-report.json').read_text())['renderer'],'Chromium')
                self.step(fmt,stem+'_review',self.review_response)

    @unittest.skipUnless(CHROME.is_file() and PYTHON.is_file(),'Set STUDIO_GRAPHICS_TEST_CHROMIUM and STUDIO_GRAPHICS_TEST_PYTHON')
    def test_canonical_carousel(self):
        copy={str(i):[['Բարև','Barev','Привет'],['Նոր','Nor','Новый'],['Այո','Ayo','Да']] for i in range(2,7)}
        layout={'positions':{str(i):[[80,400,400,150],[80,620,400,150],[80,840,400,150]] for i in range(2,7)},
                'card_rgba':[0.1,0.2,0.3,0.9],'card_radius':16}
        self.record('carousel_script',{'data':{'copy':copy,'cta':'Сохрани'}})
        self.record('carousel_art_direction',{'data':{'layout':layout}})
        self.step('carousel-engine','carousel_backgrounds',self.design_response(7),count=7)
        _,published=self.step('carousel-engine','carousel_bake',None)
        self.assertEqual(len(list(published.glob('slide-*.png'))),7)
        self.assertEqual(json.loads((published/'graphics-report.json').read_text())['status'],'TECHNICAL_PASS_PENDING_VISUAL_QA')
        self.step('carousel-engine','carousel_review',self.review_response)


if __name__=='__main__':
    unittest.main()
