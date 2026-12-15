import { useQuery } from "@tanstack/react-query";
import {
  fetchFiles,
  fileQueryOptions,
  scopeLabel,
  unavailableOnRevocation,
  type FilePage,
  type Library,
} from "./files-api";
import { VersionKnowledge } from "./version-knowledge";
import styles from "./files.module.css";

// The library and the source list have distinct permissions. Show only
// collectible versions from the latest page, never their contents.
export function CollectionCandidates({
  library,
  base,
  queryKey,
  refresh,
}: {
  library: Library;
  base: string;
  queryKey: string[];
  refresh: () => Promise<void>;
}) {
  const scope = library === "COMPANY" ? "COMPANY" : "ALL";
  const recent = useQuery({
    ...fileQueryOptions,
    queryKey: [...queryKey, "list", "candidates", library],
    queryFn: ({ signal }) =>
      fetchFiles<FilePage>(
        base + "?page=1&limit=20&scope=" + scope,
        signal,
      ).catch(unavailableOnRevocation),
  });
  if (!recent.isSuccess || recent.isFetching || !recent.data?.textEnabled)
    return null;
  const choices = recent.data.items
    .flatMap((item) => {
      const entry = item.knowledge;
      if (
        entry?.library !== library ||
        !entry.canManage ||
        entry.category ||
        item.status !== "PUBLISHED" ||
        item.parseStatus !== "READY"
      )
        return [];
      return [{ item, entry }];
    })
    .slice(0, 3);
  if (!choices.length) return null;
  return (
    <section className={styles.candidates} aria-label="近期可收录的文件">
      <h2>近期可收录的文件</h2>
      {choices.map(({ item, entry }) => (
        <div key={item.versionId} className={styles.candidate}>
          <div>
            <strong>{item.title}</strong>
            <div className={styles.meta}>
              {scopeLabel[item.scope]} · V{item.versionNumber}
            </div>
          </div>
          <VersionKnowledge
            version={{
              id: item.versionId,
              filename: item.filename,
              versionNumber: item.versionNumber,
            }}
            knowledge={entry}
            base={base}
            url={base + "/" + item.id}
            queryKey={queryKey}
            disabled={false}
            onChange={refresh}
          />
        </div>
      ))}
    </section>
  );
}
