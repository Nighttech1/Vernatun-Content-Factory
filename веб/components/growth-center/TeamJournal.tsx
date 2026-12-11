import type { JournalEntry } from "@/lib/growth-center/team-journal";
import { displayMonth, shortDate } from "./funnel-display";
import panel from "./dynamics.module.css";
import styles from "./team-journal.module.css";

const kindLabel = {rule:"Инструкция", skill:"Навык", note:"Заметка"};
type Props = {rows?: JournalEntry[]; month: string; moduleLabel?: string; error: boolean};

export function TeamJournal({rows, month, moduleLabel, error}: Props) {
  return <section className={panel.panel} data-testid="growth-team-journal" aria-labelledby="team-journal-title">
    <div className={panel.panelHeading}>
      <h2 id="team-journal-title">Журнал команды</h2>
      <span className={styles.subtitle}>{moduleLabel || "Контент-директор"} · {displayMonth(month)}</span>
    </div>
    {rows?.length ? <div className={styles.scroll}>
      <table aria-labelledby="team-journal-title">
        <thead><tr><th scope="col">Дата</th><th scope="col">Тип</th><th scope="col">Обновления и рекомендации</th></tr></thead>
        <tbody>{rows.map((row,index) => <tr key={row.date + row.title + index}>
          <td><time dateTime={row.date}>{shortDate(row.date)}</time></td>
          <td><span data-kind={row.kind}>{kindLabel[row.kind]}</span></td>
          <th scope="row">
            <strong>{row.title}</strong>
            <p>{row.text}</p>
            <div>{row.author}
              {row.source && <a href={"https://github.com/Nighttech1/Vernatun-Content-Factory/blob/main/" + row.source}
                target="_blank" rel="noreferrer" aria-label={"Источник · " + row.title}>Источник ↗</a>}
            </div>
          </th>
        </tr>)}</tbody>
      </table>
    </div> : <p role="status" className={styles.subtitle}>
      {error ? "Не удалось загрузить журнал." : rows ? "За этот месяц записей нет." : "Загружаем журнал…"}
    </p>}
  </section>;
}
