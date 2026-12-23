import { useEffect } from "react";
import { useBrand } from "../brand/useBrand.js";

/** Sets the tab title as "<page> · <product name>". The <Page> component calls this for you. */
export function useDocumentTitle(title: string | undefined): void {
  const { name, ready } = useBrand();
  useEffect(() => {
    if (!ready) return;
    document.title = title ? `${title} · ${name}` : name;
  }, [title, name, ready]);
}
