"""Capture the trusted, entirely embedded Studio image composition in offline Chromium."""
from pathlib import Path
import sys
from playwright.sync_api import sync_playwright


def capture(source, target, chrome):
    html=source.read_text(encoding='utf8')
    with sync_playwright() as driver:
        with driver.chromium.launch(executable_path=str(chrome),args=['--no-sandbox','--disable-dev-shm-usage']) as browser:
            page=browser.new_page(viewport={'width':1080,'height':1350},device_scale_factor=1)
            page.route('**/*', lambda route: route.abort())
            page.set_content(html,wait_until='load')
            ready=page.evaluate("""async () => {
                const images=[...document.images];
                await Promise.all(images.map(im=>im.decode()));
                const raw=getComputedStyle(document.querySelector('main')).backgroundImage;
                const match=/^url\\("(data:image\\/png;base64,[^"]+)"\\)$/.exec(raw);
                if(!match) return false;
                const bg=new Image();bg.src=match[1];await bg.decode();
                await document.fonts.ready;
                return bg.width===1080 && bg.height===1350 && images.every(im=>im.naturalWidth>0);
            }""")
            if not ready:
                raise ValueError('Missing approved local artwork')
            page.screenshot(path=str(target))


if __name__=='__main__':
    capture(*map(Path,sys.argv[1:]))
