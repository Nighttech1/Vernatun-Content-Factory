import Link from "next/link";
import type { PublishedContent } from "@/lib/growth-center/analytics-model";
import { averageMetric, displayMonth, displayValue, metricLabels, metricValue, shortDate, funnelLabels, type FunnelMetricId } from "./funnel-display";
import styles from "./published-table.module.css";
import panel from "./dynamics.module.css";

const labels = {...metricLabels, ...funnelLabels};
const basic: FunnelMetricId[] = ["views", "likes", "comments", "shares", "saves"];
const extra: FunnelMetricId[] = ["averageWatchSeconds", "awareness", "desire", "registration", "attendance", "return", "membership"];

function editorLink(row: PublishedContent) {
  const query = row.editorId ? new URLSearchParams({edit:row.editorId}) :
    new URLSearchParams({publication:row.id, title:row.title.slice(0,200)});
  return "/studio/" + encodeURIComponent(row.moduleId) + "?" + query;
}

type Props = {rows: PublishedContent[]; month: string; modules: Map<string,string>; loading: boolean; error: boolean};
export function PublishedTable({rows, month, modules, loading, error}: Props) {
  const columns = [...basic, ...extra.filter(id => rows.some(row => metricValue(row,id) !== null))];
  return <section className={panel.panel} data-testid="growth-publications" aria-labelledby="published-title">
    <div className={panel.panelHeading}>
      <h2 id="published-title">Опубликованный контент</h2>
      <span className={styles.month}>{displayMonth(month)}</span>
    </div>
    {rows.length ? <div className={styles.scroll}>
      <table aria-labelledby="published-title">
        <thead>
          <tr><th scope="col">Публикация</th>{columns.map(id => <th scope="col" key={id}>{labels[id]}</th>)}</tr>
          <tr className={styles.average}><th scope="row">В среднем на публикацию</th>
            {columns.map(id => <td key={id} data-average={id}>{displayValue(id,averageMetric(rows,id))}</td>)}
          </tr>
        </thead>
        <tbody>{rows.map(row => <tr key={row.id} id={row.id}>
          <th scope="row"><Link href={editorLink(row)} prefetch={false}>
            <span>{shortDate(row.date)} · {modules.get(row.moduleId) ?? row.moduleId}</span>
            {row.title}
            {row.measuredAt && <span>Замер {new Date(row.measuredAt).toLocaleDateString("ru-RU",{timeZone:"Europe/Moscow"})}{row.reposts != null && " · Репосты " + row.reposts}</span>}
            {row.viewsSource && <span>{row.viewsSource==="public"?"Публичные просмотры":"Воспроизведения из статистики"}{row.viewsMeasuredAt && " · "+shortDate(row.viewsMeasuredAt.slice(0,10))}</span>}
          </Link>
          {row.code && <a className={styles.original} href={`https://www.instagram.com/p/${row.code}/`} target="_blank" rel="noreferrer">Смотреть в Instagram ↗</a>}</th>
          {columns.map(id => <td key={id}>{displayValue(id,metricValue(row,id))}</td>)}
        </tr>)}</tbody>
      </table>
    </div> : <p className={styles.empty} role="status">{error ? "Не удалось загрузить публикации." :
      loading ? "Загружаем публикации…" : "За этот месяц публикаций нет."}</p>}
  </section>;
}
