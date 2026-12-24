# Data layer

- `client.ts`: `api.get/post/put/patch(path, [body], schema, { query, signal })`, `api.send(method, path, body?)` for responses you ignore, `api.upload(path, file, schema, { fields })` for multipart (fields go before the file). Every response is parsed with a zod schema imported from `@scp/shared/<name>`. Do not write response types by hand when a schema exists.
- Errors: every failure is an `ApiError` with `status` (0 = network), `code` (the server's `{ error }`) and `serverMessage`. A 401 on any call other than login sends the user to `/login` and back afterwards.
- `queryClient.ts`: 4xx errors are not retried, network and 5xx errors are retried twice. Queries are fresh for 30 s. Mutations never retry on their own.
- `errors.ts`: `errorMessage(err)` gives a sentence (looks up `apiError.<code>` in the messages file first). `useApiErrorToast()` is the convention for mutation errors: a persistent error toast, with Retry when you pass `retry`.
- `keys.ts`: every query key comes from `qk`. Shape: `[domain]`, `[domain, "list", filters]`, `[domain, "detail", id]`, `[domain, name]`. After a mutation, invalidate `qk.<domain>.all()` and, if a count changed, `qk.nav.counts()`.
- `jobs.ts`: `useJob(id)` polls every 2 s until a terminal state or a 4xx answer, more slowly after errors and not in a hidden tab; `useJobActions(id)` gives retry and cancel; `useTrackedJob(key)` remembers a job id in sessionStorage so progress survives navigation and reloads. Render progress with `<JobProgress jobId title steps>` from `ui/`.
- `navCounts.ts`: `useNavCounts()` feeds the counts in the navigation. Add your page's source there.

```ts
import { ideaViewSchema } from "@scp/shared/ideas";
const ideaListSchema = z.object({ ideas: z.array(ideaViewSchema) }); // or the shared list schema

const ideas = useQuery({
  queryKey: qk.ideas.list({ status }),
  queryFn: ({ signal }) => api.get("/api/ideas", ideaListSchema, { query: { status }, signal }),
});

const showError = useApiErrorToast();
const qc = useQueryClient();
const accept = useMutation({
  mutationFn: (id: string) => api.send("POST", `/api/ideas/${id}/accept`),
  onSuccess: () => {
    void qc.invalidateQueries({ queryKey: qk.ideas.all() });
    void qc.invalidateQueries({ queryKey: qk.nav.counts() });
  },
  onError: (err, id) =>
    showError(err, { title: "Could not accept the idea", retry: () => accept.mutate(id) }),
});
```

The job view schema lives in `jobs.ts` because `@scp/shared` has none yet. Move it to shared when the server adds one.
