"use client";

import { useEffect, useRef, useState } from "react";
import { instagramPostKey } from "@/lib/growth-center/media-results";

type Props = { cover?: string | null; video?: string | null; permalink?: string | null };

export function ReelPoster({cover, video, permalink}: Props) {
  const code = permalink && instagramPostKey(permalink);
  const [failed, setFailed] = useState<string[]>([]);
  const reject = (url: string) => setFailed(list => list.includes(url) ? list : [...list, url]);
  // Instagram CDN signatures expire. Resolve a fresh title image from the verified
  // shortcode, falling back to the direct endpoint, then the linked render.
  const signed = cover && /^https:\/\/[^/]+\.(cdninstagram\.com|fbcdn\.net)\//i.test(cover);
  const images = [
    !signed && (!code || !cover?.startsWith("https://") || (typeof window !== "undefined" && cover.startsWith(window.location.origin + "/"))) && cover,
    code && "/api/studio-production/reel-covers/" + code,
    code && "https://www.instagram.com/p/" + code + "/media/?size=l",
    cover,
  ];
  // Chromium may fetch every lazy image inside a scrolling gallery. Do not
  // resolve remote covers, including their fallback chains, off screen.
  const image = useRef<HTMLImageElement>(null);
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    const node = image.current;
    if (seen || !node) return;
    if (!window.IntersectionObserver) { setSeen(true); return; }
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) { observer.disconnect(); setSeen(true); }
    }, {rootMargin:"80px"});
    observer.observe(node);
    return () => observer.disconnect();
  }, [seen, cover, permalink]);
  const poster = images.find((s): s is string => !!s && !failed.includes(s));
  const local = poster && !poster.startsWith("/api/studio-production/reel-covers/") &&
    (poster.startsWith("data:image/webp;base64,") || poster.startsWith("/") || (typeof window !== "undefined" && poster.startsWith(window.location.origin + "/")));
  if (poster) return <img ref={image} key={poster} src={seen || local ? poster : undefined} alt="" loading="lazy" decoding="async" referrerPolicy="no-referrer"
    onError={() => reject(poster)}/>;
  if (video && !failed.includes(video)) return <VideoStill key={video} url={video} onFailure={() => reject(video)}/>;
  return null;
}

// The video fallback only runs for visible cards and never starts playback.
function VideoStill({url,onFailure}: {url:string;onFailure:()=>void}) {
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    const load = () => {node.src = url.split("#")[0] + "#t=0.04";};
    if (!window.IntersectionObserver) {load();return;}
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) {observer.disconnect();load();}
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, [url]);
  return <video ref={ref} muted playsInline aria-hidden preload="metadata" onError={onFailure}
    style={{position:"absolute",inset:0,width:"100%",height:"100%",objectFit:"cover",pointerEvents:"none"}}/>;
}
