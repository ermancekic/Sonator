import { useState } from 'react';
import type { ReactNode } from 'react';
import type { EditorSlots } from './editor-types';
import { FeedbackPanel, type FeedbackPanelProps } from './FeedbackPanel';
import { useT } from './i18n';
import { Icon } from './icons';
import { ResizablePanel } from './ResizablePanel';

/**
 * The right panel of an editor: a resizable section with the tabs "Properties | History" and the listening notes,
 * then the asset details. The children are the properties of whatever the editor has selected. The notes stay
 * mounted while another tab shows, so a half-written note and the count of open ones survive switching.
 */
export function Inspector({ slots, feedback, children }: { slots: EditorSlots; feedback?: Omit<FeedbackPanelProps, 'onCount'>; children: ReactNode }) {
  const t = useT();
  const [tab, setTab] = useState<'properties' | 'history' | 'notes'>('properties');
  const [openNotes, setOpenNotes] = useState(0);
  const tabButton = (id: typeof tab, icon: string, label: string) => <button
    role="tab"
    aria-selected={tab === id}
    className={tab === id ? 'selected' : ''}
    onClick={() => setTab(id)}
  ><Icon name={icon} size={14}/> {label}</button>;
  const notesLabel = openNotes ? t('Hörnotizen ({count} offen)', { count: openNotes }) : t('Hörnotizen');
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
        {feedback && <button
          role="tab" aria-selected={tab === 'notes'} className={`notes-tab${tab === 'notes' ? ' selected' : ''}`}
          aria-label={notesLabel} title={notesLabel} onClick={() => setTab('notes')}
        ><Icon name="message" size={15}/>{openNotes > 0 && <span className="notes-count">{openNotes}</span>}</button>}
      </div>
      {tab === 'properties' && <div className="tab-body">{children}</div>}
      {tab === 'history' && slots.history}
      {feedback && <div className="tab-body" hidden={tab !== 'notes'}><FeedbackPanel {...feedback} onCount={setOpenNotes}/></div>}
    </ResizablePanel>
    {slots.details}
  </ResizablePanel>;
}
