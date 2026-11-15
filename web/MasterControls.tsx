// The master section both editors share: level, reverb, echo, clipper and limiter.
import { Fragment } from 'react';
import { REVERB_TYPES } from '../src/rules';
import type { Master, Operation, ReverbType } from '../src/types';
import { useT } from './i18n';
import { MASTER_LABELS, MASTER_SLIDERS, masterOperation, masterValue, type MasterPath } from './mix-helpers';
import { ParamSlider } from './PatchEditor';
import { OPTION_LABELS } from './patch-helpers';

export function MasterControls({ master, disabled, onPreview, onCommit }: {
  master: Master;
  disabled: boolean;
  /** While a slider moves: the operations under the cursor, for a live preview. null when the gesture is over. */
  onPreview(operations: Operation[] | null): void;
  /** One finished change: becomes one revision. */
  onCommit(operations: Operation[]): void;
}) {
  const t = useT();
  return <>
    {(Object.keys(MASTER_SLIDERS) as MasterPath[]).map(path => <Fragment key={path}>
      {path === 'reverb.size' && <label className="param-row" title={t('Klassisch ist der ursprüngliche Hall, Saal klingt dichter und natürlicher.')}>
        <span>{t('Hall: Art')}</span>
        <select value={master.reverb.type} disabled={disabled} onChange={event => onCommit([{ op: 'set_master', reverb: { type: event.target.value as ReverbType } }])}>
          {REVERB_TYPES.map(type => <option key={type} value={type}>{t(OPTION_LABELS[type])}</option>)}
        </select>
      </label>}
      <ParamSlider
        spec={{ ...MASTER_SLIDERS[path], description: t(MASTER_SLIDERS[path].description) }} value={masterValue(master, path)} label={t(MASTER_LABELS[path])} disabled={disabled}
        onPreview={values => onPreview(values ? [masterOperation(values)] : null)}
        onCommit={values => onCommit([masterOperation(values)])}
      />
    </Fragment>)}
    <label className="param-row inline-check" title={t('Fängt Pegelspitzen ab, damit nichts übersteuert.')}>
      <span>{t('Limiter')}</span>
      <input type="checkbox" role="switch" checked={master.limiter} disabled={disabled} onChange={event => onCommit([{ op: 'set_master', limiter: event.target.checked }])}/>
    </label>
  </>;
}
