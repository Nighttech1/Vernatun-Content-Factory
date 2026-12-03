"use client";

import {useState} from "react";
import {DesignLibraryCarousel} from "@/components/settings/DesignLibraryCarousel";
import {DesignPreviewPanel} from "@/components/settings/DesignPreviewPanel";
import {designRoles, designFonts, designAnimations, defaultCardDesign, type CardDesign, type TextStyle, type DesignGuide} from "@/lib/studio-production/card-design";
import type {Card} from "./client";
import styles from "./card-design.module.css";

const roles = {title:"Титульный", heading:"Заглавный", body:"Обычный"};
const fonts = {"mv-weekend":"MV Weekend", "aa-logotyper":"AA Logotyper", glanz:"Glanz", "noto-serif":"Noto Serif Display"};
const animations = {none:"Без анимации",fade:"Проявление",slide:"Сдвиг",pop:"Увеличение"};
type Props = {card:Card; motion:boolean; busy:boolean; onSave:(patch:{design?:Partial<Record<keyof CardDesign, Partial<TextStyle>>>; designGuide?:DesignGuide|null})=>Promise<boolean>};

export function CardDesignPanel({card, motion, busy, onSave}:Props) {
  const [preview, setPreview] = useState(false);
  const [replay,setReplay] = useState(0);
  const [saved,setSaved] = useState(false);
  const [missing,setMissing] = useState<Record<string,boolean>>({});
  const guide = card.designGuide;
  const design = card.design ?? defaultCardDesign;
  async function save(patch:Parameters<Props["onSave"]>[0]) {
    setSaved(false);
    setSaved(await onSave(patch));
  }
  return <section className={styles.panel} data-testid="card-design-panel" aria-label="Дизайн материала">
    <div className={styles.header}><h3>Типографика</h3><span role="status">{busy ? "Сохраняем…" : saved ? "Сохранено" : ""}</span></div>
    {designRoles.map(role => {
      const style = design[role];
      return <fieldset key={role} className={styles.role}>
        <legend>{roles[role]}</legend>
        <div className={styles.sample} key={style.font+style.animation+replay} data-animation={motion ? style.animation : "none"}>
          {missing[style.font] ? <span>{fonts[style.font]}</span> : <img width={280} height={46}
            src={`/api/studio-production/design-samples/${style.font}`} alt={`Вернатун · ${fonts[style.font]}`}
            onError={()=>setMissing(prev=>({...prev,[style.font]:true}))}/>}
        </div>
        <div className={styles.controls}>
          <label>Шрифт<select aria-label={`${roles[role]} · шрифт`} data-testid={"design-font-"+role} value={style.font} disabled={busy}
            onChange={e=>void save({design:{[role]:{font:e.currentTarget.value as TextStyle["font"]}}})}>
            {designFonts.map(font=><option key={font} value={font}>{fonts[font]}</option>)}
          </select></label>
          {motion && <label>Появление<select aria-label={`${roles[role]} · появление`} data-testid={"design-animation-"+role} value={style.animation} disabled={busy}
            onChange={e=>void save({design:{[role]:{animation:e.currentTarget.value as TextStyle["animation"]}}})}>
            {designAnimations.map(animation=><option key={animation} value={animation}>{animations[animation]}</option>)}
          </select></label>}
        </div>
      </fieldset>;
    })}
    {motion && <button type="button" className={styles.replay} onClick={()=>setReplay(prev=>prev+1)}>Повторить анимацию</button>}
    <details className={styles.library}><summary>Оформление материала{guide ? " · "+guide.name : ""}</summary>
      <DesignLibraryCarousel selectedId={guide?.id ?? null} disabled={busy} onSelect={slot=>void save({designGuide:{id:slot.id,name:slot.name,markdown:slot.markdown}})} onRequestPreviewOpen={()=>setPreview(true)}/>
      {guide && <button type="button" disabled={busy} onClick={()=>void save({designGuide:null})}>Снять выбранный стиль</button>}
      <DesignPreviewPanel markdown={guide?.markdown ?? ""} fileName={guide?.name ?? "DESIGN.md"} open={preview} onOpenChange={setPreview} showToggle={false}/>
    </details>
  </section>;
}
