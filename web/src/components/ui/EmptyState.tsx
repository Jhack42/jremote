import type { ReactNode } from 'react'
import { Icon } from './Icon'

export function EmptyState({
  icon = 'monitor',
  title,
  description,
  action
}: {
  icon?: 'monitor' | 'clock' | 'star' | 'transfer' | 'search' | 'globe' | 'file' | 'lock'
  title: string
  description: string
  action?: ReactNode
}): React.JSX.Element {
  return (
    <div className="empty-state">
      <span className="empty-icon"><Icon name={icon} size={20} /></span>
      <strong>{title}</strong>
      <span className="empty-description">{description}</span>
      {action && <div className="empty-action">{action}</div>}
    </div>
  )
}
