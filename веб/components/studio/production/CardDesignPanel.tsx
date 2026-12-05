"use client";

import {preload} from "react-dom";
import {useEffect, useRef, useState, type CSSProperties} from "react";
import {
  defaultCardDesign, designAnimations, designFonts, designRoles,
  type CardDesignPatch, type DesignAnimation, type HookStyle, type TextStyle,
} from "@/lib/studio-production/card-design";
import type {Card} from "./client";
import styles from "./card-design.module.css";

const roles = {title: "Титульный", heading: "Заглавный", body: "Обычный"};
const fonts = {"mv-weekend": "MV Weekend", "aa-logotyper": "AA Logotyper", glanz: "Glanz", "noto-serif": "Noto Serif Display"};
const animations: Record<DesignAnimation, string> = {
  none: "Без анимации", fade: "Проявление", slide: "Сдвиг вверх", pop: "Увеличение",
  "slide-down": "Сдвиг вниз", "slide-left": "Сдвиг влево", "slide-right": "Сдвиг вправо",
  "zoom-out": "Уменьшение", bounce: "Отскок", pulse: "Пульсация",
  "rotate-left": "Поворот влево", "rotate-right": "Поворот вправо", stretch: "Растяжение", blur: "Из размытия", typewriter: "Печать по буквам",
};
type Props = {card: Card; motion: boolean; busy: boolean; onSave: (patch: {design: CardDesignPatch}) => Promise<boolean>};

// Swatches are rendered from the licensed production fonts on the VPS.
// Warm the small same-origin images once the user is inside a production card.
export function preloadDesignSamples(design: Card["design"]) {
  for (const role of designRoles) {
    const style = {...defaultCardDesign[role], ...design?.[role]};
    const url = `/api/studio-production/design-samples/${style.font}`;
    preload(url, {as: "image", fetchPriority: "low"});
    if (style.animation === "typewriter" || (role === "title" && design?.hook?.animation === "typewriter")) {
      preload(url + "?effect=typewriter", {as: "image", fetchPriority: "low"});
    }
  }
}

function AnimationOptions() {
  return designAnimations.map(id => <option key={id} value={id}>{animations[id]}</option>);
}

function StyleSample({style, duration = 0.3, replay}: {style: TextStyle; duration?: number; replay: number}) {
  const [failedFont, setFailedFont] = useState<string>();
  const sampleUrl = `/api/studio-production/design-samples/${style.font}`;
  const sampleCss = {
    // The swatch was typeset at 72px on a 560px canvas. This window shows a 540px crop of the frame.
    "--swatch-width": `${100 * (560 / 72) * style.size / 540}%`,
    "--sample-text-size": `${100 * style.size / 540}cqw`,
    "--sample-color": style.color,
    "--sample-duration": `${duration}s`,
    "--typing-mask": `url("${sampleUrl}?effect=typewriter")`,
    "--swatch-mask": `url("${sampleUrl}")`,
  } as CSSProperties;
  return <div className={styles.sample} style={sampleCss} role="img" aria-label={`Образец шрифта ${fonts[style.font]}, ${style.size} пикселей, ${style.color}`}>
    <div className={styles.animated} data-animation={style.animation} key={`${style.animation}-${duration}-${replay}`}>
      {failedFont === style.font ? <span className={styles.fallback}>{Array.from("Вернатун", (letter, i) => <span key={i} style={{"--letter": i} as CSSProperties}>{letter}</span>)}</span> : <span className={styles.swatch}>
        <img width={560} height={92} src={sampleUrl} alt="" onError={() => setFailedFont(style.font)}/>
      </span>}
    </div>
    {failedFont === style.font && <small className={styles.sampleUnavailable}>Образец {fonts[style.font]} недоступен</small>}
  </div>;
}

// Native color pickers fire input while dragging and change once a color is accepted.
function ColorField({value, label, testId, disabled, save}: {
  value: string; label: string; testId: string; disabled: boolean; save: (color: string) => Promise<boolean>;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const saveRef = useRef(save);
  useEffect(() => {saveRef.current = save;}, [save]);
  useEffect(() => {
    const field = inputRef.current;
    if (!field) return;
    field.value = value;
    const commit = async () => {
      const color = field.value.toUpperCase();
      if (color !== value && !await saveRef.current(color)) field.value = value;
    };
    field.addEventListener("change", commit);
    return () => field.removeEventListener("change", commit);
  }, [value]);
  return <label>Цвет<span className={styles.colorField}>
    <input ref={inputRef} type="color" aria-label={label} data-testid={testId} defaultValue={value} disabled={disabled}/>
    <span aria-hidden="true">{value}</span>
  </span></label>;
}

function NumberField({value, label, caption, testId, min, max, step = 1, disabled, save}: {
  value: number; label: string; caption: string; testId: string; min: number; max: number; step?: number;
  disabled: boolean; save: (value: number) => Promise<boolean>;
}) {
  return <label>{caption}<input key={value} type="number" min={min} max={max} step={step} required
    aria-label={label} data-testid={testId} defaultValue={value} disabled={disabled}
    onKeyDown={event => {if (event.key === "Enter") {event.preventDefault(); event.currentTarget.blur();}}}
    onBlur={async event => {
      const field = event.currentTarget;
      if (!field.reportValidity()) return;
      if (value !== field.valueAsNumber && !await save(field.valueAsNumber)) field.value = String(value);
    }}/></label>;
}

export function CardDesignPanel({card, motion, busy, onSave}: Props) {
  const [replay, setReplay] = useState(0);
  const [saved, setSaved] = useState(false);
  const [pendingIntro, setPendingIntro] = useState<boolean | null>(null);
  const design = card.design;
  const title = {...defaultCardDesign.title, ...design?.title};
  const hook = {...defaultCardDesign.hook, ...design?.hook};
  async function save(design: CardDesignPatch) {
    setSaved(false);
    const ok = await onSave({design});
    setSaved(ok);
    return ok;
  }
  async function changeIntro(intro: boolean) {
    setPendingIntro(intro);
    try {
      await save({hook: {intro}});
    } finally {
      setPendingIntro(null);
    }
  }
  return <section className={styles.panel} data-testid="card-design-panel" aria-label="Дизайн материала">
    <div className={styles.header}><h3>Шрифт</h3><span role="status">{busy ? "Сохраняем…" : saved ? "Сохранено" : ""}</span></div>
    {designRoles.map(role => {
      const style = {...defaultCardDesign[role], ...design?.[role]};
      return <fieldset key={role} className={styles.role}>
        <legend>{roles[role]}</legend>
        <StyleSample style={motion ? style : {...style, animation: "none"}} replay={replay}/>
        <div className={styles.controls}>
          <label>Гарнитура<select aria-label={`${roles[role]} · шрифт`} data-testid={"design-font-" + role} value={style.font} disabled={busy}
            onChange={e => void save({[role]: {font: e.currentTarget.value as TextStyle["font"]}})}>
            {designFonts.map(font => <option key={font} value={font}>{fonts[font]}</option>)}
          </select></label>
          {motion && <label>Появление<select aria-label={`${roles[role]} · появление`} data-testid={"design-animation-" + role} value={style.animation} disabled={busy}
            onChange={e => void save({[role]: {animation: e.currentTarget.value as DesignAnimation}})}><AnimationOptions/></select></label>}
          <NumberField caption="Размер, px" label={`${roles[role]} · размер`} testId={"design-size-" + role} min={12} max={240} value={style.size} disabled={busy}
            save={size => save({[role]: {size}})}/>
          <ColorField label={`${roles[role]} · цвет`} testId={"design-color-" + role} value={style.color} disabled={busy} save={color => save({[role]: {color}})}/>
        </div>
      </fieldset>;
    })}
    {motion && <>
      <div className={styles.header}><h3>Хук</h3></div>
      <div className={styles.hook}>
        <label className={styles.toggle}><input type="checkbox" data-testid="design-hook-no-intro" checked={!(pendingIntro ?? hook.intro)} disabled={busy || pendingIntro !== null}
          onChange={e => void changeIntro(!e.currentTarget.checked)}/>Без вводного дубля</label>
        <p>При включении первым идёт основной клип. Текстовый хук можно наложить поверх него.</p>
        <StyleSample style={{...title, animation: hook.animation === "inherit" ? title.animation : hook.animation}} duration={hook.duration} replay={replay}/>
        <div className={styles.controls}>
          <label>Анимация хука<select aria-label="Анимация хука" data-testid="design-hook-animation" value={hook.animation} disabled={busy}
            onChange={e => void save({hook: {animation: e.currentTarget.value as HookStyle["animation"]}})}>
            <option value="inherit">Как у титульного</option><AnimationOptions/>
          </select></label>
          <NumberField caption="Длительность появления, с" label="Длительность появления хука" testId="design-hook-duration" min={0.1} max={3} step={0.01}
            value={hook.duration} disabled={busy} save={duration => save({hook: {duration}})}/>
        </div>
      </div>
      <button type="button" className={styles.replay} onClick={() => setReplay(prev => prev + 1)}>Повторить анимацию</button>
    </>}
  </section>;
}
