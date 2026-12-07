import type { ReactNode } from 'react'

export function PageHeading({
  eyebrow,
  title,
  description,
  action
}: {
  eyebrow?: string
  title: string
  description: string
  action?: ReactNode
}): React.JSX.Element {
  return (
    <div className="page-heading-row">
      <div>
        {eyebrow && <div className="eyebrow">{eyebrow}</div>}
        <h1>{title}<span className="title-period">.</span></h1>
        <p className="page-subtitle">{description}</p>
      </div>
      {action && <div className="page-heading-action">{action}</div>}
    </div>
  )
}
