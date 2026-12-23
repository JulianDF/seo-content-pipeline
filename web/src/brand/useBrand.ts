import { type BrandDto, brandSchema } from "@scp/shared/brand";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo } from "react";
import { api } from "../api/client.js";
import { qk } from "../api/keys.js";
import {
  applyBrand,
  type Brand,
  brandFromDto,
  DEFAULT_BRAND,
  readCachedBrand,
  writeCachedBrand,
} from "./brand.js";

/**
 * The current brand. Public endpoint, so it works on the login page. Starts from the copy saved
 * by the last visit (and still asks the server), keeps that copy fresh and applies the accent
 * and favicon to the document. Until the first answer, `ready` is false when there is no copy.
 */
export function useBrand(): Brand {
  const query = useQuery({
    queryKey: qk.brand.current(),
    retry: false,
    staleTime: 60_000,
    queryFn: async ({ signal }): Promise<BrandDto> => {
      const dto = await api.get("/api/brand", brandSchema, { signal });
      writeCachedBrand(dto);
      return dto;
    },
    initialData: () => readCachedBrand() ?? undefined,
    initialDataUpdatedAt: 0,
  });
  const brand = useMemo<Brand>(() => {
    if (query.data) return brandFromDto(query.data);
    // No answer: wait while loading, show the defaults when the server cannot be reached.
    return query.isPending ? { ...DEFAULT_BRAND, ready: false } : DEFAULT_BRAND;
  }, [query.data, query.isPending]);
  useEffect(() => {
    if (brand.ready) applyBrand(brand);
  }, [brand]);
  return brand;
}
