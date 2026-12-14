/** Skill detail dialog using the shared modal behavior. */
import { useCallback, useState, type ReactNode } from 'react'
import clsx from 'clsx'
import { Button, IconCloseOutlineRegular, Modal, Tag } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { SkillPresentation } from './skill-presentation.ts'
import type { SkillCenterLocaleKey } from './types.ts'
import cardStyles from './SkillCard.module.css'
import styles from './SkillDetailModal.module.css'

/** Detail dialog inputs. */
export interface SkillDetailModalProps {
  readonly skill: SkillPresentation
  readonly source?: 'account' | 'shared' | undefined
  readonly customRemovable: boolean
  readonly t: (key: SkillCenterLocaleKey) => string
  readonly onClose: () => void
  readonly state: 'install' | 'installed' | 'update' | 'loading' | 'conflict'
  readonly onInstall: (skill: SkillPresentation) => void
  readonly onRemove: () => Promise<boolean>
}

/**
 * Render the selected skill's published description as plain text.
 * @param props - The selected skill, localized text, and user actions.
 * @returns the skill details and confirmation for removal of an installed skill.
 */
export function SkillDetailModal({
  skill, source, customRemovable, t, onClose, state, onInstall, onRemove,
}: SkillDetailModalProps): ReactNode {
  const [confirmation, setConfirmation] = useState<'closed' | 'confirm' | 'removing' | 'failed'>('closed')
  const official = source === undefined
  const removeAction = official ? 'remove' : 'deleteCustom'
  const removing = confirmation === 'removing'
  const requestRemoval = useCallback((): void => { setConfirmation('confirm') }, [])
  const cancel = useCallback((): void => { if (!removing) setConfirmation('closed') }, [removing])
  const confirm = useCallback(async (): Promise<void> => {
    setConfirmation('removing')
    const removed = await onRemove()
    setConfirmation(removed || official ? 'closed' : 'failed')
  }, [official, onRemove])
  const install = useCallback((): void => { onInstall(skill) }, [onInstall, skill])
  const confirmRemoval = useCallback((): void => { void confirm() }, [confirm])
  const paragraphs = descriptionParagraphs(skill.descriptionMarkdown)
  const { name, version } = skill
  return (<>
    <Modal open headless onClose={onClose} title={name} className={clsx(styles.modal)}>
      <Button variant="ghost" size="sm" className={styles.close} aria-label={t('close')} onClick={onClose}>
        <IconCloseOutlineRegular size={16} />
      </Button>
      <div className={styles.content}>
        <div className={styles.intro}>
          <span className={clsx(cardStyles.glyph, styles.icon)} aria-hidden>{Array.from(name)[0]}</span>
          <div className={styles.titleRow}>
            <h2 className={styles.title}>{name}</h2>
            {version !== undefined && <Tag tone="quiet">{t('versionValue').replace('{version}', version)}</Tag>}
          </div>
          <p className={styles.summary}>{skill.summary}</p>
        </div>
        <section className={styles.instructions} aria-labelledby="skill-detail-description">
          <h3 id="skill-detail-description" className={styles.descriptionTitle}>{t('description')}</h3>
          {paragraphs.length === 0
            ? <p className={styles.paragraph}>{t('noDescription')}</p>
            : paragraphs.map(paragraph => <p key={paragraph.id} className={styles.paragraph}>{paragraph.text}</p>)}
        </section>
      </div>
      {official && <div className={styles.actions}>
        {(state === 'installed' || state === 'update') && <Button variant="outline" onClick={requestRemoval}>{t(removeAction)}</Button>}
        {(state === 'install' || state === 'update') && <Button variant="primary" onClick={install}>{t(state)}</Button>}
        {(state === 'loading' || state === 'conflict') && <Tag tone="neutral">{t(state === 'loading' ? 'installStateLoading' : 'identityConflict')}</Tag>}
      </div>}
      {!official && customRemovable && <div className={styles.actions}>
        <Button variant="outline" onClick={requestRemoval}>{t(removeAction)}</Button>
      </div>}
    </Modal>
    <Modal open={confirmation !== 'closed'} onClose={cancel} title={t(official ? 'removeOfficialTitle' : 'deleteCustom')} closeLabel={t('close')}
      description={t(official ? 'removeOfficialDescription' : 'deleteCustomDescription').replace('{name}', () => name)}
      footer={<>
        <Button variant="outline" data-modal-autofocus disabled={removing} onClick={cancel}>{t('installCancel')}</Button>
        <Button variant="primary" disabled={removing} onClick={confirmRemoval}>
          {removing ? t(official ? 'removingOfficial' : 'deletingCustom') : t(removeAction)}
        </Button>
      </>}>
      {confirmation === 'failed' && <p role="alert">{t('deleteCustomFailed')}</p>}
    </Modal>
  </>)
}

/** Retain readable Markdown text lines from the published description. */
function descriptionParagraphs(markdown: string): readonly { readonly id: string; readonly text: string }[] {
  const lines = markdown.split(/\r?\n/).map(line => line.trim()).filter(Boolean)
  const seen = new Map<string, number>()
  return lines.map((line) => {
    const text = line.replace(/^#{1,6}\s+/, '')
    const occurrence = seen.get(text) ?? 0
    seen.set(text, occurrence + 1)
    return { id: `${text}:${occurrence}`, text }
  })
}
