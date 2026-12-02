/**
 * Who is working, as a small animated mark: a terminal agent by its MCP client ("Claude Code", "Codex") or Beacon's own
 * AI by its model ("claude", "openai", "apple"). Original shapes, no one's logo; anything else gets Beacon's pulse.
 */
type Style = "orbit" | "arc" | "bloom" | "pulse";

const STYLES: Record<string, { style: Style; color: string }> = {
  "claude code": { style: "orbit", color: "#e8875f" },
  claude: { style: "orbit", color: "#e8875f" },
  codex: { style: "arc", color: "#9db4ff" },
  openai: { style: "arc", color: "#9db4ff" },
  apple: { style: "bloom", color: "#c9a7ff" },
};

export function AiWorking({ who, working = true, size = 16 }: { who: string; working?: boolean; size?: number }) {
  const { style, color } = STYLES[who.toLowerCase()] ?? { style: "pulse" as const, color: "var(--color-accent)" };
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      className={`ai-working shrink-0 ${working ? "" : "ai-working-idle"}`}
      style={{ color }}
      aria-hidden
      data-ai-working={style}
      data-ai-working-idle={working ? undefined : true}
    >
      {style === "orbit" && (
        <g className="ai-spin">
          <circle cx="8" cy="2.5" r="2" fill="currentColor" />
          <circle cx="12.8" cy="10.8" r="2" fill="currentColor" opacity="0.7" />
          <circle cx="3.2" cy="10.8" r="2" fill="currentColor" opacity="0.4" />
        </g>
      )}
      {style === "arc" && (
        <>
          <circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" strokeOpacity="0.25" strokeWidth="2" />
          <path className="ai-spin" d="M8 2a6 6 0 0 1 6 6" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
        </>
      )}
      {style === "bloom" &&
        [0, 1, 2, 3].map((i) => <rect key={i} className="ai-bloom" x="7" y="1.5" width="2" height="5" rx="1" fill="currentColor" transform={`rotate(${i * 45} 8 8)`} style={{ animationDelay: `${i * 0.15}s` }} />)}
      {style === "pulse" && (
        <>
          <circle className="ai-ring" cx="8" cy="8" r="3" fill="none" stroke="currentColor" strokeWidth="1.5" />
          <circle className="ai-ring" cx="8" cy="8" r="3" fill="none" stroke="currentColor" strokeWidth="1.5" style={{ animationDelay: "0.6s" }} />
          <circle cx="8" cy="8" r="2.5" fill="currentColor" />
        </>
      )}
    </svg>
  );
}
