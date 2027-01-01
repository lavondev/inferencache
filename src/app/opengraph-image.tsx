import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { ImageResponse } from "next/og";

export const alt =
  "Inferencache: see what is eating your usage limit. A free tool for Claude Code, Codex and Antigravity.";
export const size = {
  width: 1200,
  height: 630,
};
export const contentType = "image/png";

// The site's typeface (SIL Open Font License, see assets/fonts/OFL.txt), read once when the module loads.
const regular = await readFile(join(process.cwd(), "assets/fonts/InstrumentSans-Regular.ttf"));
const semibold = await readFile(join(process.cwd(), "assets/fonts/InstrumentSans-SemiBold.ttf"));

export default function Image() {
  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          flexDirection: "column",
          justifyContent: "space-between",
          background: "#0c0c0b",
          color: "#efefea",
          padding: "64px 72px",
          fontFamily: "Instrument Sans",
        }}
      >
        {/* Top brand row */}
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
          <div style={{ display: "flex", alignItems: "center", gap: "14px" }}>
            <svg width="40" height="40" viewBox="0 0 32 32" fill="none">
              <rect
                x="0.75"
                y="0.75"
                width="30.5"
                height="30.5"
                rx="8"
                fill="#181817"
                stroke="rgba(239, 239, 234, 0.16)"
                strokeWidth="1.25"
              />
              <path
                d="M 19.95 24.09 A 9 9 0 1 1 19.95 7.91"
                stroke="#efefea"
                strokeWidth="3.6"
                strokeLinecap="round"
              />
              <circle cx="23.79" cy="11.5" r="1.95" fill="#eb6a63" />
              <path
                d="M 24.99 16.31 A 9 9 0 0 1 23.79 20.5"
                stroke="#eb6a63"
                strokeWidth="3.6"
                strokeLinecap="round"
              />
            </svg>
            <span style={{ fontSize: "26px", fontWeight: 600, letterSpacing: "-0.025em" }}>
              Inferencache
            </span>
          </div>
          <div
            style={{
              display: "flex",
              alignItems: "center",
              borderRadius: "8px",
              border: "1px solid rgba(255, 255, 255, 0.12)",
              background: "#1c1c1c",
              padding: "10px 18px",
              fontSize: "18px",
              color: "#b0b0b0",
            }}
          >
            {"Free and open source"}
          </div>
        </div>

        {/* Center headline */}
        <div style={{ display: "flex", flexDirection: "column", gap: "20px", maxWidth: "920px" }}>
          <div
            style={{
              display: "flex",
              flexDirection: "column",
              fontSize: "76px",
              fontWeight: 600,
              lineHeight: 1.02,
              letterSpacing: "-0.04em",
              color: "#f5f5f5",
            }}
          >
            <span>{"See what's eating"}</span>
            <span>
              {"your"}
              <span style={{ color: "#eb6a63", marginLeft: "0.2em" }}>{"usage limit."}</span>
            </span>
          </div>
          <div style={{ fontSize: "24px", lineHeight: 1.45, color: "#a3a3a3" }}>
            {"Find out where Claude Code, Codex and Antigravity waste your tokens, and how to fix it."}
          </div>
        </div>

        {/* Bottom CLI command strip */}
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            borderRadius: "10px",
            border: "1px solid rgba(255, 255, 255, 0.10)",
            background: "#202020",
            padding: "18px 24px",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: "12px", fontSize: "22px" }}>
            <span style={{ color: "#eb6a63", fontWeight: 700 }}>$</span>
            <span style={{ color: "#efefea" }}>{"npx @inferencache/cache dashboard --open"}</span>
          </div>
          <div style={{ fontSize: "18px", color: "#8c8c8c" }}>{"Nothing leaves your computer"}</div>
        </div>
      </div>
    ),
    {
      ...size,
      fonts: [
        { name: "Instrument Sans", data: regular, style: "normal", weight: 400 },
        { name: "Instrument Sans", data: semibold, style: "normal", weight: 600 },
      ],
    },
  );
}
