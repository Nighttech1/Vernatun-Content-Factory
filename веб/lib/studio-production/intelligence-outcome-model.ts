export const outcomeMetrics = {
  views:"Просмотры", reach:"Охват", likes:"Лайки", sends:"Отправки", shares:"Поделились", reposts:"Репосты", saves:"Сохранения",
} as const;
export type OutcomeMetric = keyof typeof outcomeMetrics;
export type Measured = {measuredAt:string} & Partial<Record<OutcomeMetric,number|null>>;
export type OutcomeRow = {
  card:string; title:string; shortcode:string; publishedAt:string; url:string; reference:string; referenceUrl:string|null;
  tags:string[]; profiles:string[]; versions:number[]; version:number|null; measurement:Measured|null;
};
export type Suggestion = {group:string; metric:OutcomeMetric; sample:number; baseline:number; rate:number; otherRate:number};
export type Outcomes = {rows:OutcomeRow[]; recommendations:Suggestion[]; conflicting:number};
