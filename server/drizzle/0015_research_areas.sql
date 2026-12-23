-- Research areas became objects with rule categories. A stored brief in the old shape (areas as
-- plain text) is removed, so the site falls back to the seed brief.
DELETE FROM "settings"
WHERE "key" = 'research_brief'
  AND jsonb_typeof("value" -> 'areas' -> 0) = 'string';
