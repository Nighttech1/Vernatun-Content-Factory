import {
  CalendarDays, Captions, Clapperboard, FileText, Film, Image, Layers, LayoutGrid,
  MonitorPlay, Scissors, Send, Video, RectangleVertical, SquarePlay, type LucideIcon, type LucideProps,
} from "lucide-react";

const manifestIcons: Record<string, LucideIcon> = { Clapperboard, FileText, Image, Layers, Send, Video };
const productionIcons: Record<string, LucideIcon> = {
  posters: CalendarDays, "word-cards": Captions, youtube: SquarePlay, "youtube-shorts": RectangleVertical,
  "custom-info-video": MonitorPlay, "custom-clips-to-reels": Scissors,
};

export function StudioModuleIcon({moduleId, icon, ...props}: LucideProps & {moduleId: string; icon?: string}) {
  const Icon = moduleId === "custom-reels" ? Film : manifestIcons[icon ?? ""] ?? productionIcons[moduleId] ?? LayoutGrid;
  return <Icon data-studio-icon={moduleId} aria-hidden="true" {...props}/>;
}
