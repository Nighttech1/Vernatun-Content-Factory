export type ScoutProfile = {
  id:string; label:string; prompt:string; queries:string[];
  min_actors:number; max_actors:number; min_cuts:number; max_cuts:number; max_difficulty:number; meme_insert_required:boolean|null;
};
export type ScoutSettings = {
  revision:string; prompt_version:string; target_count:number;
  schedule_days:number[]; schedule_time:string; timezone:string;
  freshness_windows_days:number[]; min_views_for_popularity:number; views_24h:number; views_72h:number; views_7d:number;
  relative_min_views:number; relative_multiplier:number; min_actors:number; max_actors:number; max_total_crew:number;
  max_shooting_minutes:number; max_duration_seconds:number; max_cuts:number; max_difficulty:number;
  max_queries:number; max_retries:number; meme_insert_required:boolean|null; priority_platform:string;
  platforms:string[]; sources:string[]; languages:string[]; countries:string[]; humor_tags:string[];
  profile_ids:string[]; profiles:ScoutProfile[]; prompts:Record<"system"|"writer"|"director", string>;
};
export const scoutSources:Record<string,string> = {instagram:"Instagram",youtube:"YouTube Shorts",tiktok:"TikTok",shorti:"Shorti",later:"Later",
  creative_center:"TikTok Creative Center",trari:"Trari",viralhooks:"ViralHooks",open_web:"Другие открытые публикации"};
