import { brandSchema } from "@scp/shared/brand";
import { useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";
import { qk } from "../../../../api/keys.js";
import { applyBrand, brandFromDto, writeCachedBrand } from "../../../../brand/brand.js";

/**
 * After any brand change: reads the brand again past the browser's HTTP cache (the public
 * endpoint is cached for a few seconds), then updates the query cache, the saved copy and the
 * document, so the change shows at once without a reload.
 */
export function useBrandCommit() {
  const qc = useQueryClient();
  return useCallback(async () => {
    const res = await fetch("/api/brand", { cache: "reload", credentials: "same-origin" });
    if (!res.ok) throw new Error("brand_reload_failed");
    const dto = brandSchema.parse(await res.json());
    writeCachedBrand(dto);
    qc.setQueryData(qk.brand.current(), dto);
    applyBrand(brandFromDto(dto));
  }, [qc]);
}
