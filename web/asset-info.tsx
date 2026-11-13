import type { Asset, AssetKind } from '../src/types';
import { msg, useT } from './i18n';
import { formatDuration } from './view-helpers';

export const KIND_LABELS: Record<AssetKind, string> = { sfx: 'SFX', music: msg('Musik') };
export const KIND_ICONS: Record<AssetKind, string> = { sfx: 'wave', music: 'note' };

/** The SFX / Music pill of asset cards and headings. */
export function KindBadge({ kind }: { kind: AssetKind }) {
  const t = useT();
  return <span className={`kind-badge ${kind}`}>{t(KIND_LABELS[kind])}</span>;
}

/** Cheap facts shown next to an asset: its duration and, for music, tempo and key. */
export function assetFacts(asset: Asset, locale: string): string[] {
  const { durationSec, bpm, key } = asset.info;
  const facts = [formatDuration(durationSec, locale)];
  if (asset.kind === 'music') {
    if (bpm !== undefined) facts.push(`${bpm} BPM`);
    if (key) facts.push(key);
  }
  return facts;
}
