"""Fixed local compositors. Called inside the worker's offline graphics namespace."""
import argparse
import base64
import hashlib
import json
from pathlib import Path
import shutil
import subprocess
import tempfile

REPO = Path(__file__).resolve().parents[2]
BAKE = REPO / 'shared/pipelines/carousel/bake'
FONT = REPO / 'shared/brand/fonts'
ASSETS = REPO / 'projects/vernatun/brand/assets'
ENGINE = Path('/opt/vernatun-media/engines/graphics')
SIZE = (1080, 1350)


def sha(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def json_out(path, data):
    path.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding='utf-8')


def read_image(path):
    from PIL import Image
    if path.stat().st_size > 16 * 1024 * 1024:
        raise ValueError('PNG exceeds the local compositor limit')
    with Image.open(path) as image:
        if image.format != 'PNG' or image.size != SIZE:
            raise ValueError('Expected an original 1080×1350 PNG')
        image.verify()


def data_uri(path):
    return 'data:image/png;base64,' + base64.b64encode(path.read_bytes()).decode('ascii')


def single(output, scratch, tone, poster, chrome, canonical_python):
    from PIL import Image
    image = output / 'accepted-01.png'
    read_image(image)
    if tone not in ('light','dark'):
        raise ValueError('Missing approved logotype tone')
    template = (REPO / 'projects/vernatun/departments/telegram-graphics/templates/meeting-schedule-poster.html')
    if poster:
        emblem = REPO / 'веб/public/brand/vernatun-emblem.png'
        with Image.open(emblem) as im:
            rgba = im.convert('RGBA')
            rgba.crop(rgba.getchannel('A').getbbox()).save(scratch / 'emblem.png')
        html = template.read_text().replace('../../../../../веб/public/brand/vernatun-emblem.png', data_uri(scratch/'emblem.png'))
        html = html.replace('data-tone="dark"', f'data-tone="{tone}"').replace('</style>',
            '.logo img{display:block;margin-bottom:21px}.logo strong{line-height:1}</style>')
    else:
        logo = ASSETS / f'vernatun-logo-{tone}.png'
        html = '<!doctype html><html><meta charset="utf-8"><style>html,body{margin:0;width:1080px;height:1350px}main{height:100%;background:center/cover url(BACKGROUND_ASSET)}img{position:absolute;top:54px;right:54px;width:160px}</style><main><img alt="Вернатун" src="' + data_uri(logo) + '"></main></html>'
    html = html.replace('BACKGROUND_ASSET',data_uri(image))
    # All data URIs are made by the worker from vetted PNGs. No model-supplied markup.
    source = output / 'composition.html'
    source.write_text(html, encoding='utf-8')
    png = output / 'original.png'
    subprocess.run([canonical_python, Path(__file__).with_name('capture.py'), source, png, chrome],check=True,timeout=90)
    read_image(png)
    with Image.open(png) as composite, Image.open(image) as original:
        # A blank screenshot or a missing logo must not pass a production gate.
        from PIL import ImageChops
        diff=ImageChops.difference(composite.convert('RGB'),original.convert('RGB'))
        rect=diff.getbbox()
        if not rect or rect[0]<700 or rect[1]>120 or rect[2]>1080 or rect[3]>500:
            raise ValueError('Screenshot did not preserve original and logo area')
    manifest={'renderer':'Chromium','backgroundSha256':sha(image),'sha256':sha(png),'dimensions':SIZE,
              'logoTone':tone,'template':'meeting-schedule-poster' if poster else 'approved-image-lockup',
              'artApproval':False,'editorApproval':False}
    json_out(output/'graphics-report.json',manifest)


def carousel(output, scratch, plan, chrome, canonical_python):
    from fontTools.ttLib import TTFont
    assets=scratch/'assets'
    assets.mkdir()
    names=[]
    for n in range(1,8):
        original=output/f'accepted-{n:02d}.png'
        read_image(original)
        names.append(f'background-{n:02d}.png')
        shutil.copyfile(original,assets/names[-1])
    shutil.copyfile(FONT/'Glanz.otf',assets/'Glanz.otf')
    font=TTFont(REPO/'веб/public/fonts/noto-sans-armenian.woff2')
    font.flavor=None
    font.save(assets/'NotoSansArmenian.ttf')
    for tone in ['dark','light']:
        shutil.copyfile(ASSETS/f'vernatun-logo-{tone}.png',assets/f'logo-{tone}.png')
    layout=plan['layout']
    case={'case_kind':'production','case_id':plan['id'],'production_job_id':plan['id'],
          'brief_version':plan['scriptVersion'],'script_status':'ACCEPTED','canvas':list(SIZE),'backgrounds':names,
          'background_statuses':['ACCEPTED']*7,'copy':plan['copy'],'positions':layout['positions'],
          'style':{'card_rgba':layout['card_rgba'],'card_radius':layout['card_radius'],
          'logo':{'top':54,'right':54,'width':160,'dark_asset':'logo-dark.png','light_asset':'logo-light.png'},
          'arrow':{'mode':'local-black-white','final_slide':False}},
          'fonts':{'primary':{'family':'Glanz','path':'Glanz.otf'},'armenian':{'family':'Noto Sans Armenian','path':'NotoSansArmenian.ttf'}},
          'typography':{'large':[38,28,29],'compact':[34,25,27]},'version':plan['artVersion'],'cta':plan['cta'],
          'asset_hashes':{p.name:sha(p) for p in assets.iterdir()}}
    job=scratch/'job.json'; build=scratch/'bake';json_out(job,case)
    subprocess.run(['/usr/bin/python3',BAKE/'preview.py','--job',job,'--asset-root',assets,'--output',build],check=True,timeout=180)
    subprocess.run([str(canonical_python),BAKE/'canonical.py','--build',build,'--chromium',str(chrome)],check=True,timeout=240)
    report=json.loads((build/'canonical-report.json').read_text())
    if report['status']!='TECHNICAL_PASS_PENDING_VISUAL_QA' or len(report['slides'])!=7:
        raise ValueError('Canonical bake did not pass')
    for n, slide in enumerate(report['slides'],1):
        name=f'slide-{n:02d}.png'; png=build/'chromium-output'/name
        read_image(png)
        if sha(png)!=slide['sha256']:
            raise ValueError('Canonical PNG hash mismatch')
        shutil.copyfile(png,output/name)
    shutil.copyfile(build/'canonical-report.json',output/'graphics-report.json')


def main():
    parser=argparse.ArgumentParser()
    parser.add_argument('mode',choices=['single','carousel'])
    args=parser.parse_args()
    output=Path.cwd()/'output'
    plan=json.loads((Path.cwd()/'graphics-plan.json').read_text())
    chrome=ENGINE/'chromium'
    if not chrome.is_file():
        chrome=Path('/usr/bin/chromium')
    canonical_python=ENGINE/'bin/python3'
    if not canonical_python.is_file():
        canonical_python=Path('/usr/bin/python3')
    with tempfile.TemporaryDirectory(dir=output) as tmp:
        if args.mode=='single':
            single(output,Path(tmp),plan['tone'],plan['poster'],chrome,canonical_python)
        else:
            carousel(output,Path(tmp),plan,chrome,canonical_python)


if __name__=='__main__':
    main()
