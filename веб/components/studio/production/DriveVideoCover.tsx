"use client";

import Image from "next/image";
import { Film, ExternalLink } from "lucide-react";
import { driveUrl, privateMediaUrl } from "./client";
import styles from "./production.module.css";

export function DriveVideoCover({href, cover, title, testId}: {href: string; cover?: string; title: string; testId?: string}) {
  const target = driveUrl(href);
  if (!target) return null;
  const poster = privateMediaUrl(cover);
  return <a className={styles.driveCover} href={target} target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer"
    data-testid={testId} aria-label={`Открыть «${title}» на Google Диске`}>
    {poster ? <Image unoptimized width={480} height={320} src={poster} alt="" /> : <Film aria-hidden="true" size={36}/>}
    <span>Открыть на Google Диске <ExternalLink size={15} aria-hidden="true"/></span>
  </a>;
}
