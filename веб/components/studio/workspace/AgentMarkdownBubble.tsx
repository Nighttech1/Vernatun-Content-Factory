"use client";

import { MarkdownDocument } from "@/components/studio/documents/MarkdownDocument";

export function AgentMarkdownBubble({content, className}: {content: string; className?: string}) {
  return <div data-testid="agent-markdown-bubble" className={className}>
    <MarkdownDocument>{content}</MarkdownDocument>
  </div>;
}
