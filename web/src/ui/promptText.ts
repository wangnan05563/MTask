/** 提示词卡片摘要：从 Markdown 正文提取一段纯文本，避免在网格里跑完整解析。 */
export function promptExcerpt(content: string, max = 160): string {
  return content
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/[#>*_`~\-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
}
