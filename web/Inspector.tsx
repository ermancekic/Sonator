import { useState } from 'react';
import type { ReactNode } from 'react';
import type { EditorSlots } from './editor-types';
import { useT } from './i18n';
import { Icon } from './icons';
import { ResizablePanel } from './ResizablePanel';

/**
 * The right panel of an editor: a resizable section with the tabs "Properties | History", then the asset details.
 * The children are the properties of whatever the editor has selected.
 */
export function Inspector({ slots, children }: { slots: EditorSlots; children: ReactNode }) {
  const t = useT();
  const [tab, setTab] = useState<'properties' | 'history'>('properties');
  const tabButton = (id: typeof tab, icon: string, label: string) => <button
    role="tab"
    aria-selected={tab === id}
    className={tab === id ? 'selected' : ''}
    onClick={() => setTab(id)}
  ><Icon name={icon} size={14}/> {label}</button>;
  return <ResizablePanel
    as="aside"
    id="inspector"
    label={t('Eigenschaften')}
    className="inspector"
    edge="left"
    minSize={230}
    flexiblePanel=".editor"
  >
    <ResizablePanel
      id="inspector-tabs"
      label={t('Eigenschaften und Verlauf')}
      className="inspector-section tabs-section"
      edge="bottom"
      minSize={185}
    >
      <div className="inspector-tabs" role="tablist">
        {tabButton('properties', 'sliders', t('Eigenschaften'))}
        {tabButton('history', 'history', t('Verlauf'))}
      </div>
      {tab === 'properties' ? <div className="tab-body">{children}</div> : slots.history}
    </ResizablePanel>
    {slots.details}
  </ResizablePanel>;
}
