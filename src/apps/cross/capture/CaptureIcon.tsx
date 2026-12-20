import { createContext, memo, useContext } from "react";

// The linked panel uses only the shared controls and the host's label density.
export const IndependentCapture = createContext(false);

const shared = {
  full: "M3 4h18v13H3zM8 21h8M12 17v4",
  window: "M2 5h20v14H2zM2 9h20M5 7h1",
  region: "M3 9V4h5M16 4h5v5M21 15v5h-5M8 20H3v-5M12 8v8M8 12h8",
  close: "M6 6l12 12M18 6L6 18",
  maximize: "M5 5h14v14H5z",
  restore: "M4 8h12v12H4zM8 8V4h12v12h-4",
  minus: "M5 12h14",
  plus: "M5 12h14M12 5v14",
  fit: "M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5M8 9h8v6H8z",
  more: "M4 6h16M4 12h16M4 18h16M9 4v4M15 10v4M8 16v4",
};

const glyphs = {
  ...shared,
  full: "M4 4h16q2 0 2 2v9q0 2-2 2H4q-2 0-2-2V6q0-2 2-2Z M9 21h6m-3-4v4",
  window:
    "M4 4h16q2 0 2 2v12q0 2-2 2H4q-2 0-2-2V6q0-2 2-2Z M2 9h20M5 6.5h.2m2.6 0H8",
  region:
    "M3 8V5q0-2 2-2h3m8 0h3q2 0 2 2v3m0 8v3q0 2-2 2h-3m-8 0H5q-2 0-2-2v-3M12 8v8m-4-4h8",
  more: "M3 7h4m4 0h10M3 17h10m4 0h4M7 7a2 2 0 1 0 4 0a2 2 0 1 0-4 0m6 10a2 2 0 1 0 4 0a2 2 0 1 0-4 0",
  shutter:
    "M22 12A10 10 0 1 1 2 12a10 10 0 1 1 20 0M12 2l5.8 10M3.34 7H15m-11.66 10L9.1 7m2.9 15L6.2 12m14.46 5H9m11.66-10L14.9 17",
  system: "M12 3a9 9 0 1 1 0 18a9 9 0 1 1 0-18M12 3v18M15 6v12m3-10v8",
  light:
    "M16 12a4 4 0 1 1-8 0a4 4 0 1 1 8 0M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.4 1.4m11.2 11.2L19 19M5 19l1.4-1.4M17.6 6.4L19 5",
  dark: "M21 14A9 9 0 0 1 10 3a9 9 0 1 0 11 11Z",
  paste:
    "M9 5H6q-2 0-2 2v12q0 2 2 2h12q2 0 2-2V7q0-2-2-2h-3M9 3h6v4H9zM9 12h6m-6 4h4",
  copy: "M10 9h9q2 0 2 2v8q0 2-2 2h-9q-2 0-2-2v-8q0-2 2-2ZM15 6V5q0-2-2-2H5q-2 0-2 2v9q0 2 2 2",
  save: "M12 3v12m-5-5 5 5 5-5M4 16v3q0 2 2 2h12q2 0 2-2v-3",
  check: "M4 12l5 5L20 6",
  clock: "M21 12a9 9 0 1 1-18 0a9 9 0 1 1 18 0M12 7v5l3 2",
  back: "M4 12h16M11 5l-7 7 7 7",
  retake: "M4 11a8 8 0 1 1 1 6M4 5v6h6",
  resize: "M14 4h6v6m-7 1 7-7M10 20H4v-6m0 6 7-7",
  select: "M4 3l16 9-7 1 4 7-3 1-4-7-4 5Z",
  arrow: "M4 20 20 4M9 4h11v11",
  line: "M4 20 20 4",
  rect: "M3 5h18v14H3z",
  ellipse: "M22 12a10 8 0 1 1-20 0a10 8 0 1 1 20 0Z",
  text: "M4 8V4h16v4m-8-4v16M8 20h8",
  pen: "M4 15 16 3q1-1 2 0l3 3q1 1 0 2L9 20l-6 1 1-6Zm10-10 5 5M4 15l5 5",
  highlight: "M4 14 16 2l6 6-12 12Zm2 2-3 4h5m1-11 6 6",
  step: "M21 12a9 9 0 1 1-18 0a9 9 0 1 1 18 0M10 10l2-2v8m-2 0h4",
  mask: "M3 6h18v12H3zM3 11l5-5m-5 10L13 6m-7 12L18 6m-7 12L21 8m-5 10 5-5",
  mosaic: "M3 3h6v6H3zm12 0h6v6h-6zM9 9h6v6H9zm-6 6h6v6H3zm12 0h6v6h-6z",
  lens: "M17 10a7 7 0 1 1-14 0a7 7 0 1 1 14 0Zm-2 5 6 6M7 10h6m-3-3v6",
  crop: "M6 2v14q0 2 2 2h14M2 6h14q2 0 2 2v14",
  rotate: "M4 10a8 8 0 0 1 15-2l1 2m0-6v6h-6M5 14h8v7H5z",
  undo: "M4 9h10a6 6 0 0 1 6 6v3M9 4 4 9l5 5",
  redo: "M20 9H10a6 6 0 0 0-6 6v3M15 4l5 5-5 5",
  remove: "M3 6h18M9 3h6m-10 3 1 15h12l1-15m-9 4v7m4-7v7",
  extend: "M5 9V3h14v6M5 15v6h14v-6M3 12h3m4 0h4m4 0h3",
};

export const CaptureIcon = memo(function CaptureIcon({
  name,
}: {
  name: keyof typeof glyphs;
}) {
  const independent = useContext(IndependentCapture);
  if (!independent && !(name in shared)) return null;
  return (
    <svg
      className="capture-icon"
      viewBox="0 0 24 24"
      width="21"
      height="21"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <path
        d={independent ? glyphs[name] : shared[name as keyof typeof shared]}
      />
    </svg>
  );
});
