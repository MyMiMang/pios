export type PixelCatVariant = "pios" | "lead" | "member";
export type PixelCatSize = "sm" | "md" | "lg";

interface PixelCatAvatarProps {
  readonly variant: PixelCatVariant;
  readonly size?: PixelCatSize;
  readonly thinking?: boolean;
}

const PIXEL_ROWS: readonly string[] = [
  "................",
  "..OO........OO..",
  "..OSO......OSO..",
  ".OSPSOOOOOOSPSO.",
  ".OSPBBSBBSBBPSO.",
  ".OBBBBSBBSBBBBO.",
  ".OBBBBBBBBBBBBO.",
  ".OBBWEBBBBWEBBO.",
  ".OBBEEBBBBEEBBO.",
  ".OBKMMMNNMMMKBO.",
  "..OBMMDMMDMBO...",
  "...OOBMMMMBOO...",
  "....OTTAATTO....",
  "....OTOAAOTO....",
  ".....OOOOOO.....",
  "................",
];

type PaletteKey = "O" | "B" | "S" | "P" | "W" | "E" | "K" | "M" | "N" | "D" | "T" | "A";

const PALETTES: Readonly<Record<PixelCatVariant, Readonly<Record<PaletteKey, string>>>> = {
  // 派司：奶橘暖米色 + 珊瑚红小领结
  pios: {
    O: "#3B2B23",
    B: "#F6D4A7",
    S: "#E29B59",
    P: "#F7A8B8",
    W: "#FFFFFF",
    E: "#221A16",
    K: "#F59EA8",
    M: "#FFF3E1",
    N: "#E87A88",
    D: "#6B4B3E",
    T: "#E25A5A",
    A: "#C43E43",
  },
  // 小组组长：蓝灰银渐层 + 深海蓝小领结
  lead: {
    O: "#27303D",
    B: "#C7D4E4",
    S: "#8EA2BC",
    P: "#F2A9BC",
    W: "#FFFFFF",
    E: "#1B222C",
    K: "#F0A8B8",
    M: "#EFF4FA",
    N: "#D97F94",
    D: "#4D5D73",
    T: "#3D6CE6",
    A: "#2751C4",
  },
  // 小组成员：柔和奶牛浅灰 + 清新薄荷领结
  member: {
    O: "#2B3038",
    B: "#F0F2F5",
    S: "#647082",
    P: "#F5AFC0",
    W: "#FFFFFF",
    E: "#1D2129",
    K: "#F6B3BE",
    M: "#FFFFFF",
    N: "#E48B9B",
    D: "#586270",
    T: "#2BA676",
    A: "#1E855D",
  },
};

const PIXELS: readonly { readonly x: number; readonly y: number; readonly ch: PaletteKey }[] = (() => {
  const out: { readonly x: number; readonly y: number; readonly ch: PaletteKey }[] = [];
  for (let y = 0; y < PIXEL_ROWS.length; y += 1) {
    const row = PIXEL_ROWS[y]!;
    for (let x = 0; x < row.length; x += 1) {
      const ch = row[x]!;
      if (ch !== ".") out.push({ x, y, ch: ch as PaletteKey });
    }
  }
  return out;
})();

export function PixelCatSvg({
  variant = "pios",
  size,
}: {
  readonly variant?: PixelCatVariant;
  readonly size?: number;
}) {
  const palette = PALETTES[variant];
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      shapeRendering="crispEdges"
      aria-hidden="true"
      focusable="false"
    >
      {PIXELS.map(px => (
        <rect key={`${px.x}-${px.y}`} x={px.x} y={px.y} width="1" height="1" fill={palette[px.ch]} />
      ))}
    </svg>
  );
}

export function PixelCatAvatar({ variant, size = "md", thinking = false }: PixelCatAvatarProps) {
  return (
    <span
      className={`pixel-cat pixel-cat-${variant} pixel-cat-${size}${thinking ? " is-thinking" : ""}`}
      aria-hidden="true"
    >
      <PixelCatSvg variant={variant} />
    </span>
  );
}
