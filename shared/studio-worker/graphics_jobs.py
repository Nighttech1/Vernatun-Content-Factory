"""Trusted Studio handoffs for image review, canonical baking, and article drafts."""
from pathlib import Path
import re
import shutil

from runtime import Failure, atomic_json, checked_file, sha256

PREFIXES = ('aesthetic_graphics', 'word_cards', 'posters')
DESIGNS = {p + '_design' for p in PREFIXES} | {'carousel_backgrounds'}
BAKES = {p + '_bake' for p in PREFIXES} | {'carousel_bake'}
REVIEWS = {p + '_review' for p in PREFIXES} | {'carousel_review'}
GRAPHICS_JOBS = DESIGNS | BAKES | REVIEWS | {'seo_draft', 'tg_draft'}
REPO = Path(__file__).resolve().parents[2]


def ancestor(previous, kind, job, approved=False):
    record = next((r for r in reversed(previous) if r['type'] == kind), None)
    if not record or (approved and record['jobId'] not in job['context'].get('approvedJobIds', [])):
        raise Failure('approval_required' if approved else 'waiting_material')
    return record


def copy_inputs(root, record, work, key, hashes, guard):
    files = [a['path'] for a in record['result']['artifacts'] if a['key'] == key]
    if len(files) != len(hashes):
        raise Failure('invalid_result')
    staged = []
    for n,(name,digest) in enumerate(zip(files,hashes),1):
        guard()
        path = checked_file(root,'jobs',record['jobId'],'output',name)
        if sha256(path) != digest:
            raise Failure('invalid_result')
        dest = work/'output'/f'accepted-{n:02d}.png'
        shutil.copyfile(path,dest)
        staged.append(dest)
    return staged


def descriptor(key,path):
    return {'key':key,'path':path.name}


def execute_graphics(root,job,work,assets,previous,inference,guard,sandbox,checked_run):
    kind=job['type']
    output=work/'output'
    if kind in {'seo_draft','tg_draft'}:
        result=inference('Return the complete original article in data.body. The executor exports the approved text as Markdown.')
        data=result['data']
        required=['title','body','cta','sources']+(['description','slug','internalLinks'] if kind=='seo_draft' else [])
        if any(k not in data for k in required):
            raise Failure('invalid_result')
        sections=['# '+data['title'],data['body'],data['cta']]
        if data['sources']:
            sections+=['Источники\n\n'+'\n'.join('- '+s for s in data['sources'])]
        if kind=='seo_draft':
            sections+=['Метаописание\n\n'+data['description'],'Адрес\n\n'+data['slug']]
            if data['internalLinks']:
                sections+=['Внутренние ссылки\n\n'+'\n'.join('- '+s for s in data['internalLinks'])]
        target=output/'article.md'
        target.write_text('\n\n'.join(sections)+'\n',encoding='utf-8')
        return {'data':data,'artifacts':[descriptor('document',target)]}

    carousel=kind.startswith('carousel_')
    count=7 if carousel else 1
    prefix=kind.rsplit('_',1)[0]
    if kind in DESIGNS:
        originals=[a for a in assets if a['role']=='background']
        if len(originals)!=count:
            raise Failure('waiting_material')
        files=[]
        for n,asset in enumerate(originals,1):
            meta=asset.get('metadata',{})
            if meta.get('width')!=1080 or meta.get('height')!=1350:
                raise Failure('waiting_material')
            src=checked_file(work,'inputs',asset['id'])
            dest=output/f'background-{n:02d}.png'
            shutil.copyfile(src,dest)
            files.append(dest)
        extra=('Match slide order, background composition and cover/CTA typography to the approved script. '
               if carousel else 'Inspect the actual PNG and its exact wording against the approved copy, including spelling, branding clear space, faces and contrast. Choose tone for the logo letters.')
        result=inference(extra+' Return REWORK on missing or altered text. The owner accepts the exact input bytes before bake.',images=files)
        result['data']['backgroundHashes']=[sha256(f) for f in files]
        result['artifacts']=[descriptor('backgrounds' if carousel else 'background',f) for f in files]
        return result
    if kind in BAKES:
        accepted=ancestor(previous,'carousel_backgrounds' if carousel else prefix+'_design',job,True)
        data=accepted['result']['data']
        if data.get('artVerdict')!='ACCEPT':
            raise Failure('approval_required')
        copy_inputs(root,accepted,work,'backgrounds' if carousel else 'background',data['backgroundHashes'],guard)
        if carousel:
            script=ancestor(previous,'carousel_script',job,True)
            art=ancestor(previous,'carousel_art_direction',job)
            # Existing production pipeline requires a content-plan ID. Never fabricate a historical identifier.
            raw=' '.join(str(job['context'].get(k,'')) for k in ['title','brief','notes'])
            match=re.search(r'\bV-\d{6}-CAR-\d{2}\b',raw)
            if not match:
                raise Failure('waiting_material')
            plan={'id':match.group(),'scriptVersion':script['jobId'],'artVersion':art['jobId'],
                  'copy':script['result']['data']['copy'],'cta':script['result']['data']['cta'],
                  'layout':art['result']['data']['layout']}
        else:
            plan={'tone':data['tone'],'poster':prefix=='posters'}
        atomic_json(work/'graphics-plan.json',plan)
        checked_run([*sandbox(work),'/usr/bin/python3',str(REPO/'shared/studio-production/graphics.py'),
                    'carousel' if carousel else 'single'],work,guard,timeout=600)
        files=[output/f'slide-{i:02d}.png' for i in range(1,8)] if carousel else [output/'original.png']
        artifacts=[descriptor('slides' if carousel else 'image',f) for f in files]
        artifacts.append(descriptor('manifest',output/'graphics-report.json'))
        if not carousel:
            artifacts.append(descriptor('source',output/'composition.html'))
        return {'data':{'outputHashes':[sha256(f) for f in files]},'artifacts':artifacts}
    baked=ancestor(previous,prefix+'_bake',job)
    files=copy_inputs(root,baked,work,'slides' if carousel else 'image',baked['result']['data']['outputHashes'],guard)
    direction=inference('Art director: inspect the actual supplied final PNG files against the approved copy and art direction; explain visible defects.',images=files)
    editorial=inference('Editor: review the supplied images for readability, accurate wording, facts, dates and CTA. Check the actual output against the card.',images=files)
    return {'data':{'artVerdict':direction['data']['artVerdict'],'editorVerdict':editorial['data']['editorVerdict'],
                    'evidence':direction['data']['evidence']+'\n'+editorial['data']['evidence']},'artifacts':[]}
