import { css } from "lit";

export const operatorSharedStyles = css`
  :host {
    --bg-app: #f1f5f9;
    --bg-card: #ffffff;
    --bg-subtle: #f8fafc;
    --border-color: #cbd5e1;
    --border-strong: #94a3b8;
    --text-primary: #0f172a;
    --text-secondary: #475569;
    --text-muted: #64748b;
    --brand-primary: #0369a1;
    --brand-primary-hover: #075985;
    --brand-soft: #e0f2fe;
    --status-active: #059669;
    --status-active-bg: #ecfdf5;
    --status-active-border: #6ee7b7;
    --status-planned: #b45309;
    --status-planned-bg: #fffbeb;
    --status-planned-border: #fcd34d;
    --status-done: #475569;
    --status-done-bg: #f1f5f9;
    --status-done-border: #cbd5e1;
    --status-danger: #dc2626;
    --status-danger-bg: #fef2f2;
    --status-danger-border: #fca5a5;
    --radius-sm: 8px;
    --radius-md: 12px;
    --radius-lg: 16px;
    --shadow-sm: 0 1px 2px rgba(15, 23, 42, 0.06);
    --shadow-md: 0 4px 12px rgba(15, 23, 42, 0.08);
    --shadow-lg: 0 16px 32px rgba(15, 23, 42, 0.14);

    box-sizing: border-box;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Inter, sans-serif;
    color: var(--text-primary);
  }

  :host-context([data-theme="dark"]) {
    --bg-app: #0b1120;
    --bg-card: #131c2e;
    --bg-subtle: #0f172a;
    --border-color: #2c3b55;
    --border-strong: #475569;
    --text-primary: #f1f5f9;
    --text-secondary: #cbd5e1;
    --text-muted: #94a3b8;
    --brand-primary: #38bdf8;
    --brand-primary-hover: #0ea5e9;
    --brand-soft: rgba(56, 189, 248, 0.16);
    --status-active: #34d399;
    --status-active-bg: rgba(16, 185, 129, 0.16);
    --status-active-border: rgba(52, 211, 153, 0.45);
    --status-planned: #fbbf24;
    --status-planned-bg: rgba(245, 158, 11, 0.16);
    --status-planned-border: rgba(251, 191, 36, 0.45);
    --status-done: #cbd5e1;
    --status-done-bg: #1e293b;
    --status-done-border: #334155;
    --status-danger: #f87171;
    --status-danger-bg: rgba(239, 68, 68, 0.16);
    --status-danger-border: rgba(248, 113, 113, 0.45);
    --shadow-sm: 0 1px 3px rgba(0, 0, 0, 0.35);
    --shadow-md: 0 6px 16px rgba(0, 0, 0, 0.42);
    --shadow-lg: 0 20px 42px rgba(0, 0, 0, 0.55);
  }

  :host-context([data-theme="dark"]) .btn-primary {
    background: #0284c7;
    color: #ffffff;
  }

  :host-context([data-theme="dark"]) .btn-primary:hover:not(:disabled) {
    background: #0369a1;
  }

  :host-context([data-theme="dark"]) .btn-success {
    background: #059669;
    color: #ffffff;
  }

  :host-context([data-theme="dark"]) .btn-danger {
    background: #dc2626;
    color: #ffffff;
  }

  :host-context([data-theme="dark"]) .btn-ghost:hover:not(:disabled) {
    background: #1e293b;
  }

  :host-context([data-theme="dark"]) .alert-danger {
    color: #fecaca;
  }

  :host-context([data-theme="dark"]) .alert-warning {
    color: #fde68a;
  }

  :host-context([data-theme="dark"]) .alert-success {
    color: #a7f3d0;
  }

  :host-context([data-theme="dark"]) .alert-info {
    color: #bae6fd;
  }

  *,
  *::before,
  *::after {
    box-sizing: border-box;
  }

  .card {
    background: var(--bg-card);
    border: 1px solid var(--border-color);
    border-radius: var(--radius-md);
    box-shadow: var(--shadow-sm);
    padding: 16px;
  }

  .btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 8px;
    min-height: 44px;
    padding: 10px 16px;
    border-radius: var(--radius-sm);
    border: 1px solid transparent;
    font-size: 14px;
    font-weight: 600;
    cursor: pointer;
    transition: background 0.15s ease, border-color 0.15s ease, transform 0.08s ease;
    text-decoration: none;
    white-space: nowrap;
    font-family: inherit;
  }

  .btn:active:not(:disabled) {
    transform: scale(0.98);
  }

  .btn:disabled {
    opacity: 0.45;
    cursor: not-allowed;
  }

  .btn-primary {
    background: var(--brand-primary);
    color: #ffffff;
  }

  .btn-primary:hover:not(:disabled) {
    background: var(--brand-primary-hover);
  }

  .btn-success {
    background: var(--status-active);
    color: #ffffff;
  }

  .btn-success:hover:not(:disabled) {
    background: #047857;
  }

  .btn-danger {
    background: var(--status-danger);
    color: #ffffff;
  }

  .btn-danger:hover:not(:disabled) {
    background: #b91c1c;
  }

  .btn-secondary {
    background: var(--bg-card);
    color: var(--text-primary);
    border-color: var(--border-color);
  }

  .btn-secondary:hover:not(:disabled) {
    background: var(--bg-subtle);
    border-color: var(--border-strong);
  }

  .btn-ghost {
    background: transparent;
    color: var(--text-secondary);
  }

  .btn-ghost:hover:not(:disabled) {
    background: #e2e8f0;
    color: var(--text-primary);
  }

  .btn-sm {
    min-height: 36px;
    padding: 6px 12px;
    font-size: 13px;
  }

  .badge {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    padding: 3px 10px;
    border-radius: 999px;
    font-size: 12px;
    font-weight: 700;
    letter-spacing: 0.01em;
    border: 1px solid transparent;
  }

  .badge-active {
    background: var(--status-active-bg);
    color: var(--status-active);
    border-color: var(--status-active-border);
  }

  .badge-planned {
    background: var(--status-planned-bg);
    color: var(--status-planned);
    border-color: var(--status-planned-border);
  }

  .badge-done {
    background: var(--status-done-bg);
    color: var(--status-done);
    border-color: var(--status-done-border);
  }

  .badge-danger {
    background: var(--status-danger-bg);
    color: var(--status-danger);
    border-color: var(--status-danger-border);
  }

  .badge-info {
    background: var(--brand-soft);
    color: var(--brand-primary);
    border-color: #7dd3fc;
  }

  .field {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }

  .field label {
    font-size: 13px;
    font-weight: 600;
    color: var(--text-secondary);
  }

  .field .target-hint {
    font-weight: 700;
    color: var(--brand-primary);
    margin-left: 4px;
  }

  input[type="text"],
  input[type="number"],
  input[type="time"],
  input[type="date"],
  input[type="email"],
  input[type="password"],
  select,
  textarea {
    width: 100%;
    min-height: 44px;
    padding: 10px 12px;
    border: 1.5px solid var(--border-color);
    border-radius: var(--radius-sm);
    background: var(--bg-subtle);
    color: var(--text-primary);
    font-size: 15px;
    font-family: inherit;
    transition: border-color 0.15s ease, box-shadow 0.15s ease;
  }

  input:focus,
  select:focus,
  textarea:focus {
    outline: none;
    border-color: var(--brand-primary);
    box-shadow: 0 0 0 3px rgba(3, 105, 161, 0.16);
  }

  input.warn-input {
    border-color: var(--status-danger);
    background: var(--status-danger-bg);
  }

  .grid-2 {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 14px;
  }

  .grid-3 {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 14px;
  }

  @media (max-width: 720px) {
    .grid-2,
    .grid-3 {
      grid-template-columns: 1fr;
    }
  }

  .modal-backdrop {
    position: fixed;
    inset: 0;
    background: rgba(15, 23, 42, 0.6);
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 12px;
    z-index: 1000;
    backdrop-filter: blur(2px);
  }

  .modal-sheet {
    background: var(--bg-card);
    color: var(--text-primary);
    border: 1px solid var(--border-color);
    border-radius: var(--radius-lg);
    box-shadow: var(--shadow-lg);
    width: 100%;
    max-width: 680px;
    max-height: 92vh;
    display: flex;
    flex-direction: column;
    overflow: hidden;
  }

  .modal-header {
    padding: 14px 18px;
    border-bottom: 1px solid var(--border-color);
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    background: var(--bg-subtle);
  }

  .modal-header h2 {
    margin: 0;
    font-size: 17px;
    font-weight: 700;
  }

  .modal-body {
    padding: 18px;
    overflow-y: auto;
    display: flex;
    flex-direction: column;
    gap: 14px;
  }

  .modal-footer {
    padding: 12px 18px;
    border-top: 1px solid var(--border-color);
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 10px;
    background: var(--bg-subtle);
    flex-wrap: wrap;
  }

  .modal-footer-right {
    display: flex;
    gap: 10px;
    margin-left: auto;
  }

  .alert {
    padding: 12px 14px;
    border-radius: var(--radius-sm);
    font-size: 14px;
    border: 1px solid transparent;
    line-height: 1.4;
  }

  .alert-danger {
    background: var(--status-danger-bg);
    border-color: var(--status-danger-border);
    color: #991b1b;
  }

  .alert-warning {
    background: var(--status-planned-bg);
    border-color: var(--status-planned-border);
    color: #92400e;
  }

  .alert-success {
    background: var(--status-active-bg);
    border-color: var(--status-active-border);
    color: #065f46;
  }

  .alert-info {
    background: var(--brand-soft);
    border-color: #7dd3fc;
    color: #075985;
  }

  .muted {
    color: var(--text-muted);
    font-size: 13px;
  }
`;
