import type { ComponentProps, CSSProperties, ReactNode } from "react";
import { DocumentEditorContent } from "./DocumentEditorContent";
import { DocumentScrollTail } from "./DocumentScrollTail";

/** One ordinary rendered-document layout for editable and read-only adapters.
 * The editor owns block DOM/NodeViews; the host owns chrome and persistence. */
export function DocumentRenderBody({ gutter, underlay, children, className = "", style, ...content }: ComponentProps<typeof DocumentEditorContent> & {
  gutter: ReactNode;
  /** Painted beneath the content without isolating the shell's stacking. */
  underlay?: ReactNode;
  children?: ReactNode;
  className?: string;
  style?: CSSProperties;
}) {
  return <div className={`editor-content-shell ${className}`} style={style}>
    {underlay}
    {gutter}
    <DocumentEditorContent {...content} className="editor-content" />
    <DocumentScrollTail />
    {children}
  </div>;
}
