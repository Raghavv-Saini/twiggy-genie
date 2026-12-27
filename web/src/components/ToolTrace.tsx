import { useId, useState } from 'react';
import type { ToolTraceItem } from '../types';

interface ToolTraceProps {
  items: ToolTraceItem[];
  defaultExpanded?: boolean;
}

export function ToolTrace({ items, defaultExpanded = false }: ToolTraceProps) {
  const [expanded, setExpanded] = useState(defaultExpanded);
  const listId = useId();

  if (items.length === 0) return null;

  const errorCount = items.filter((item) => item.status === 'error').length;
  const pendingCount = items.filter((item) => item.status === 'pending').length;

  return (
    <div className="tool-trace">
      <button
        type="button"
        className="tool-trace-toggle"
        aria-expanded={expanded}
        aria-controls={listId}
        onClick={() => setExpanded((prev) => !prev)}
      >
        <span>
          <span aria-hidden="true">{expanded ? '▾' : '▸'}</span> Tool trace (
          {items.length} {items.length === 1 ? 'call' : 'calls'})
          {pendingCount > 0 ? ' · running…' : ''}
        </span>
        {errorCount > 0 ? (
          <span className="badge badge-err">{errorCount} blocked</span>
        ) : pendingCount === 0 ? (
          <span className="badge badge-ok">all ok</span>
        ) : (
          <span className="badge badge-warn">live</span>
        )}
      </button>

      {expanded && (
        <ul id={listId} className="tool-trace-list" aria-label="Tool call trace">
          {items.map((item) => (
            <li key={item.id} className="tool-trace-item">
              <div className="tool-trace-item-head">
                <span className="tool-name">{item.tool}</span>
                <span className="tool-meta">
                  {item.duration_ms !== undefined && (
                    <span>{item.duration_ms} ms</span>
                  )}
                  {item.status === 'pending' && (
                    <span className="badge badge-warn">running</span>
                  )}
                  {item.status === 'ok' && (
                    <span className="badge badge-ok">OK</span>
                  )}
                  {item.status === 'error' && (
                    <span className="badge badge-err">
                      {item.error_code ?? 'ERROR'}
                    </span>
                  )}
                </span>
              </div>

              <pre className="tool-args">
                {JSON.stringify(item.args, null, 2)}
              </pre>

              {item.error_message && (
                <p className="tool-summary">{item.error_message}</p>
              )}
              {!item.error_message && item.result_summary && (
                <p className="tool-summary">{item.result_summary}</p>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
