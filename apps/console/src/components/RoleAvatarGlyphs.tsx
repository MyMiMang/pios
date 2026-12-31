import type { RoleAvatarId } from "../api/role-avatars.ts";
import { PixelCatSvg } from "./PixelCatAvatar.tsx";

/**
 * Crisp 24x24 geometric vector character glyphs for the 12 team avatars + PixelCatSvg for pios-cat.
 * Colors reference semantic CSS variables defined per preset in styles/role-avatars.css (zero inline styles).
 */
export function RoleAvatarGlyph({ id }: { readonly id: RoleAvatarId }) {
  if (id === "pios-cat") {
    return <PixelCatSvg variant="pios" />;
  }

  switch (id) {
    case "fox-amber":
      return (
        <svg className="ra-svg" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
          <path d="M5 5.5 9.5 9.5H5.5Z" fill="var(--ra-main)" />
          <path d="M19 5.5 14.5 9.5H18.5Z" fill="var(--ra-main)" />
          <path d="M6.4 7.1 8.4 9H6.5Z" fill="var(--ra-face)" />
          <path d="M17.6 7.1 15.6 9H17.5Z" fill="var(--ra-face)" />
          <path d="M5.5 9.5h13l-1.4 6.2L12 19.2 6.9 15.7Z" fill="var(--ra-main)" />
          <path d="M7.2 13.6 12 19.2l4.8-5.6-2.5 1.3h-4.6Z" fill="var(--ra-face)" />
          <circle cx="9.6" cy="12.6" r="1.1" fill="var(--ra-ink)" />
          <circle cx="14.4" cy="12.6" r="1.1" fill="var(--ra-ink)" />
          <path d="M11 16.5h2l-1 1.3Z" fill="var(--ra-ink)" />
        </svg>
      );
    case "owl-indigo":
      return (
        <svg className="ra-svg" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
          <path d="M6 6.5 9.2 8.8h5.6L18 6.5l-.6 4.2A6 6 0 0 1 12 19a6 6 0 0 1-5.4-8.3Z" fill="var(--ra-main)" />
          <circle cx="9.5" cy="12.2" r="2.6" fill="var(--ra-face)" />
          <circle cx="14.5" cy="12.2" r="2.6" fill="var(--ra-face)" />
          <circle cx="9.5" cy="12.2" r="1.15" fill="var(--ra-ink)" />
          <circle cx="14.5" cy="12.2" r="1.15" fill="var(--ra-ink)" />
          <path d="M12 13.8 10.9 15.7h2.2Z" fill="var(--ra-accent)" />
        </svg>
      );
    case "otter-teal":
      return (
        <svg className="ra-svg" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
          <circle cx="6.6" cy="9.4" r="2.1" fill="var(--ra-main)" />
          <circle cx="17.4" cy="9.4" r="2.1" fill="var(--ra-main)" />
          <rect x="6" y="7.5" width="12" height="11" rx="5.5" fill="var(--ra-main)" />
          <ellipse cx="12" cy="14.8" rx="4.2" ry="3.1" fill="var(--ra-face)" />
          <circle cx="9.5" cy="12" r="1.05" fill="var(--ra-ink)" />
          <circle cx="14.5" cy="12" r="1.05" fill="var(--ra-ink)" />
          <ellipse cx="12" cy="14.2" rx="1.4" ry="0.95" fill="var(--ra-ink)" />
        </svg>
      );
    case "lynx-violet":
      return (
        <svg className="ra-svg" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
          <path d="M6.2 4.8 9.8 8.8H6.4Z" fill="var(--ra-main)" />
          <path d="M17.8 4.8 14.2 8.8h3.4Z" fill="var(--ra-main)" />
          <path d="M5.5 11.2 7 8.8h10l1.5 2.4-1.6 5.6L12 19l-4.9-2.2Z" fill="var(--ra-main)" />
          <ellipse cx="12" cy="15.3" rx="3.4" ry="2.2" fill="var(--ra-face)" />
          <path d="M8.6 12.1 10.6 12.6 8.8 13.3Z" fill="var(--ra-ink)" />
          <path d="M15.4 12.1 13.4 12.6 15.2 13.3Z" fill="var(--ra-ink)" />
          <path d="M11 14.6h2l-1 1.1Z" fill="var(--ra-accent)" />
        </svg>
      );
    case "shiba-coral":
      return (
        <svg className="ra-svg" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
          <path d="M6 5.8 9.8 8.8H6.3Z" fill="var(--ra-main)" />
          <path d="M18 5.8 14.2 8.8h3.5Z" fill="var(--ra-main)" />
          <rect x="5.8" y="8" width="12.4" height="10.6" rx="5.2" fill="var(--ra-main)" />
          <path d="M7.2 14.2c0-1.9 2.1-2.6 4.8-2.6s4.8.7 4.8 2.6c0 2.5-2.1 4.4-4.8 4.4s-4.8-1.9-4.8-4.4Z" fill="var(--ra-face)" />
          <circle cx="9.6" cy="12.2" r="1.05" fill="var(--ra-ink)" />
          <circle cx="14.4" cy="12.2" r="1.05" fill="var(--ra-ink)" />
          <ellipse cx="12" cy="14.5" rx="1.35" ry="0.9" fill="var(--ra-ink)" />
        </svg>
      );
    case "panda-jade":
      return (
        <svg className="ra-svg" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
          <circle cx="7.2" cy="7.5" r="2.3" fill="var(--ra-ink)" />
          <circle cx="16.8" cy="7.5" r="2.3" fill="var(--ra-ink)" />
          <circle cx="12" cy="13" r="6" fill="var(--ra-face)" />
          <ellipse cx="9.5" cy="12.4" rx="1.8" ry="2.2" fill="var(--ra-ink)" />
          <ellipse cx="14.5" cy="12.4" rx="1.8" ry="2.2" fill="var(--ra-ink)" />
          <circle cx="9.8" cy="12.1" r="0.65" fill="var(--ra-face)" />
          <circle cx="14.2" cy="12.1" r="0.65" fill="var(--ra-face)" />
          <ellipse cx="12" cy="15.2" rx="1.3" ry="0.85" fill="var(--ra-ink)" />
        </svg>
      );
    case "falcon-sky":
      return (
        <svg className="ra-svg" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
          <path d="M12 5.5c4 0 6.5 2.8 6.2 7.2-.3 3.7-2.8 6.3-6.2 6.3s-5.9-2.6-6.2-6.3C5.5 8.3 8 5.5 12 5.5Z" fill="var(--ra-main)" />
          <path d="M7.5 12.2c0-2.5 2-4.2 4.5-4.2s4.5 1.7 4.5 4.2c0 2.7-2 5.1-4.5 5.1s-4.5-2.4-4.5-5.1Z" fill="var(--ra-face)" />
          <path d="M8.4 10.6 11 11.4v1.1L8.6 12Z" fill="var(--ra-ink)" />
          <path d="M15.6 10.6 13 11.4v1.1l2.4-.5Z" fill="var(--ra-ink)" />
          <path d="M12 12.7 10.6 15.2h2.8Z" fill="var(--ra-accent)" />
        </svg>
      );
    case "bear-copper":
      return (
        <svg className="ra-svg" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
          <circle cx="7.4" cy="7.8" r="2.3" fill="var(--ra-main)" />
          <circle cx="16.6" cy="7.8" r="2.3" fill="var(--ra-main)" />
          <circle cx="7.4" cy="7.8" r="1.05" fill="var(--ra-face)" />
          <circle cx="16.6" cy="7.8" r="1.05" fill="var(--ra-face)" />
          <circle cx="12" cy="13.2" r="5.9" fill="var(--ra-main)" />
          <ellipse cx="12" cy="15.1" rx="3" ry="2.4" fill="var(--ra-face)" />
          <circle cx="9.6" cy="12" r="1.05" fill="var(--ra-ink)" />
          <circle cx="14.4" cy="12" r="1.05" fill="var(--ra-ink)" />
          <ellipse cx="12" cy="14.4" rx="1.3" ry="0.9" fill="var(--ra-ink)" />
        </svg>
      );
    case "crane-rose":
      return (
        <svg className="ra-svg" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
          <circle cx="12" cy="13" r="5.8" fill="var(--ra-face)" />
          <ellipse cx="12" cy="8.2" rx="2.6" ry="1.6" fill="var(--ra-accent)" />
          <path d="M7.2 12.4c1.2-.8 2.4-.8 3.2 0v2.8c-1.5-.3-2.6-1.2-3.2-2.8Z" fill="var(--ra-main)" />
          <path d="M16.8 12.4c-1.2-.8-2.4-.8-3.2 0v2.8c1.5-.3 2.6-1.2 3.2-2.8Z" fill="var(--ra-main)" />
          <circle cx="9.7" cy="12.2" r="0.95" fill="var(--ra-ink)" />
          <circle cx="14.3" cy="12.2" r="0.95" fill="var(--ra-ink)" />
          <path d="M12 13.6 10.7 16.4h2.6Z" fill="var(--ra-accent)" />
        </svg>
      );
    case "wolf-slate":
      return (
        <svg className="ra-svg" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
          <path d="M6.2 5 9.8 8.8H6.3Z" fill="var(--ra-main)" />
          <path d="M17.8 5 14.2 8.8h3.5Z" fill="var(--ra-main)" />
          <path d="M6 9.5h12l-1.2 6.4L12 19.2 7.2 15.9Z" fill="var(--ra-main)" />
          <path d="M8.4 13.2 12 19.2l3.6-6-2.1.9h-3Z" fill="var(--ra-face)" />
          <circle cx="9.6" cy="12" r="1.05" fill="var(--ra-accent)" />
          <circle cx="14.4" cy="12" r="1.05" fill="var(--ra-accent)" />
          <path d="M11 16.3h2l-1 1.2Z" fill="var(--ra-ink)" />
        </svg>
      );
    case "koala-sage":
      return (
        <svg className="ra-svg" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
          <circle cx="6.2" cy="11.2" r="2.8" fill="var(--ra-main)" />
          <circle cx="17.8" cy="11.2" r="2.8" fill="var(--ra-main)" />
          <circle cx="6.4" cy="11.4" r="1.4" fill="var(--ra-face)" />
          <circle cx="17.6" cy="11.4" r="1.4" fill="var(--ra-face)" />
          <circle cx="12" cy="13" r="5.5" fill="var(--ra-main)" />
          <circle cx="9.6" cy="12.2" r="1" fill="var(--ra-ink)" />
          <circle cx="14.4" cy="12.2" r="1" fill="var(--ra-ink)" />
          <rect x="10.7" y="13.2" width="2.6" height="3.2" rx="1.3" fill="var(--ra-ink)" />
        </svg>
      );
    case "deer-gold":
      return (
        <svg className="ra-svg" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
          <path d="M8.8 8.4V5.2M8.8 6.8 7.2 5.6M15.2 8.4V5.2M15.2 6.8l1.6-1.2" stroke="var(--ra-accent)" strokeWidth="1.5" strokeLinecap="round" fill="none" />
          <ellipse cx="7" cy="10.2" rx="2" ry="1.15" fill="var(--ra-main)" />
          <ellipse cx="17" cy="10.2" rx="2" ry="1.15" fill="var(--ra-main)" />
          <rect x="6.6" y="8.2" width="10.8" height="10.4" rx="5.2" fill="var(--ra-main)" />
          <ellipse cx="12" cy="15.5" rx="3" ry="2.2" fill="var(--ra-face)" />
          <circle cx="9.7" cy="12.5" r="1.05" fill="var(--ra-ink)" />
          <circle cx="14.3" cy="12.5" r="1.05" fill="var(--ra-ink)" />
          <ellipse cx="12" cy="15" rx="1.25" ry="0.85" fill="var(--ra-ink)" />
        </svg>
      );
  }
}
