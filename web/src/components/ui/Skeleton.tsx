export function Skeleton({ rows = 3 }: { rows?: number }): React.JSX.Element {
  return (
    <div className="skeleton-list" aria-label="Cargando" role="status">
      {Array.from({ length: rows }, (_, index) => <div className="skeleton-row" key={index} />)}
    </div>
  )
}
