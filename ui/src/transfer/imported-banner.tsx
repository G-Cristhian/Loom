import { S } from "../../../src/strings";

export function PinnedPaths({ paths }: { paths: readonly string[] }) {
  return (
    <div>
      <p>{S.transfer.pinnedPaths}</p>
      {paths.length ? (
        <ul className="list-disc break-all pl-5">
          {paths.map((path) => (
            <li key={path}>{path}</li>
          ))}
        </ul>
      ) : (
        <p className="hint">{S.transfer.noPinnedPaths}</p>
      )}
    </div>
  );
}

export function ImportedBanner({
  imported,
  contextFiles = [],
}: {
  imported?: true;
  contextFiles?: readonly string[];
}) {
  return imported ? (
    <div role="note" className="rounded-md border border-amber-500/50 bg-amber-500/10 p-3">
      <p className="font-medium">{S.transfer.review}</p>
      <p className="hint">{S.transfer.reviewHint}</p>
      <PinnedPaths paths={contextFiles} />
    </div>
  ) : null;
}
