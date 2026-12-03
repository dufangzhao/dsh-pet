/**
 * 极简设置台的控件层：按钮、卡片、字段、开关、下拉与状态。
 *
 * 形状只有一套：白色 20px 圆角卡片、50px 字段、黑底主按钮、白底细边次按钮、
 * 10px 圆角，没有投影、箭头或展开圆。样式住在同目录的 foundation.css；
 * 字段关联原生 label，等待和错误由实际操作结果决定。
 */
import {
  isValidElement,
  useId,
  type AriaAttributes,
  type ButtonHTMLAttributes,
  type JSX,
  type ReactNode,
  type Ref,
} from 'react';
import { CustomSelect, type CustomSelectOption } from '../../shared/CustomSelect.js';

/* -------------------------------------------------------------------- 按钮 */

/**
 * 四种轻重只有颜色差别：primary 是黑底那一格，secondary 就是原件的白底细边，
 * ghost 只留字，danger 换成危险色。没有图标位、没有按下的位移。
 */
export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger';

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  ref?: Ref<HTMLButtonElement>;
  /** 正在等结果：禁用并按 aria-busy 播报；文字仍由调用方给，控件不编造进度。 */
  busy?: boolean;
  variant?: ButtonVariant;
  size?: 'small';
  /** 文字左边的一枚图形；装饰性，名称仍由文字或 aria-label 给。 */
  icon?: ReactNode;
}

export function Button({
  busy = false,
  variant = 'secondary',
  size,
  type = 'button',
  disabled = false,
  className,
  children,
  icon,
  ...rest
}: ButtonProps): JSX.Element {
  const names =
    'btn' +
    (variant === 'secondary' ? '' : ' btn--' + (variant === 'ghost' ? 'quiet' : variant)) +
    (size === undefined ? '' : ' btn--' + size) +
    (className === undefined ? '' : ' ' + className);
  return (
    <button
      {...rest}
      type={type}
      disabled={disabled || busy}
      {...(busy ? { 'aria-busy': true as const } : {})}
      className={names}
    >
      {icon === undefined ? null : (
        <span className="btn__icon" aria-hidden="true">
          {icon}
        </span>
      )}
      {children}
    </button>
  );
}

export interface IconButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  /** 必填：图标按钮没有可见文字，读屏与悬停都靠这一句。 */
  label: string;
  variant?: ButtonVariant;
  size?: 'normal' | 'small';
  busy?: boolean;
  children: ReactNode;
}

/** 方形图标按钮：34–38px 一格，焦点环与禁用态和普通按钮一致。 */
export function IconButton({
  label,
  variant = 'ghost',
  size = 'normal',
  busy = false,
  type = 'button',
  disabled = false,
  className,
  children,
  ...rest
}: IconButtonProps): JSX.Element {
  const names =
    'icon-btn icon-btn--' +
    variant +
    (size === 'small' ? ' icon-btn--small' : '') +
    (className === undefined ? '' : ' ' + className);
  return (
    <button
      {...rest}
      type={type}
      aria-label={label}
      title={label}
      disabled={disabled || busy}
      {...(busy ? { 'aria-busy': true as const } : {})}
      className={names}
    >
      {busy ? <span className="icon-btn__busy" aria-hidden="true" /> : children}
    </button>
  );
}

/* -------------------------------------------------------------------- 卡片 */

export interface CardProps {
  title: string;
  children: ReactNode;
  /** 标题同一行右侧的真实状态或整块操作；没有就不占位。 */
  action?: ReactNode;
  className?: string;
  id?: string;
  /** QA 与页面测试用的锚点；视觉上没有任何作用。 */
  testId?: string;
}

/** 一节内容：article.card + header.card__head + h2.card__title + div.card__body。 */
export function Card({ title, children, action, className, id, testId }: CardProps): JSX.Element {
  return (
    <article
      {...(id === undefined ? {} : { id })}
      {...(testId === undefined ? {} : { 'data-testid': testId })}
      className={className === undefined ? 'card' : 'card ' + className}
    >
      <header className="card__head">
        <h2 className="card__title">{title}</h2>
        {action === undefined ? null : <div className="card__action">{action}</div>}
      </header>
      <div className="card__body">{children}</div>
    </article>
  );
}

/** 页面里的一节与卡片是同一种东西；名字分开只为读起来像页面。 */
export const Section = Card;

/* -------------------------------------------------------------------- 字段 */

/** 字段交给控件的关联契约：原生 label 的 for、错误播报的 id 与 invalid 标记。 */
export interface FieldControl {
  inputId: string;
  labelId: string;
  /** 有错误时是错误节点的 id；没有错误就是 undefined。 */
  describedBy: string | undefined;
  invalid: boolean;
}

export interface FieldProps {
  label: string;
  /** 字段用途的一句短提示；只补控件没说的信息。 */
  hint?: string;
  /**
   * 节点＝这一栏只有一件控件；函数＝拿到关联 id 自己放控件。
   * 原生 input/select/textarea 由这里套上 .inputForm，自带外壳的控件（例如 Select）原样放。
   */
  children: ReactNode | ((control: FieldControl) => ReactNode);
  /** 出现时控件标为 aria-invalid，并立即播报；不写通用提示句。 */
  error?: string;
  className?: string;
}

export function Field({ label, children, hint, error, className }: FieldProps): JSX.Element {
  const base = useId();
  const inputId = base + '-input';
  const labelId = base + '-label';
  const hintId = base + '-hint';
  const errorId = base + '-error';
  const control: FieldControl = {
    inputId,
    labelId,
    describedBy:
      [hint === undefined ? '' : hintId, error === undefined ? '' : errorId]
        .filter(Boolean)
        .join(' ') || undefined,
    invalid: error !== undefined,
  };
  const content = typeof children === 'function' ? children(control) : children;
  const native = nativeFieldOf(content);

  return (
    <div className={className === undefined ? 'field' : 'field ' + className}>
      <label className="field__label" id={labelId} htmlFor={inputId}>
        {label}
      </label>
      {hint === undefined ? null : (
        <p className="field__hint" id={hintId}>
          {hint}
        </p>
      )}
      {native === null ? (
        content
      ) : (
        <div className="inputForm" {...(native === 'textarea' ? { 'data-multiline': true } : {})}>
          {content}
        </div>
      )}
      {error === undefined ? null : (
        <p className="field__error" id={errorId} role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

/**
 * 只有原生文本控件需要那一层 50px 的外壳：多行输入用 data-multiline 收起高度。
 * 自带外壳的控件（Select、model-inline 这类组合行）不再套第二层。
 */
function nativeFieldOf(node: ReactNode): 'input' | 'select' | 'textarea' | null {
  if (!isValidElement(node)) {
    return null;
  }
  if (node.type === 'input') {
    return 'input';
  }
  if (node.type === 'select') {
    return 'select';
  }
  return node.type === 'textarea' ? 'textarea' : null;
}

/* -------------------------------------------------------------------- 下拉 */

export type SelectOption = CustomSelectOption;

export interface SelectProps {
  options: readonly SelectOption[];
  value: string;
  disabled?: boolean | undefined;
  id?: string;
  className?: string;
  'data-testid'?: string;
  'aria-label'?: string;
  'aria-labelledby'?: string;
  'aria-describedby'?: string | undefined;
  'aria-invalid'?: AriaAttributes['aria-invalid'];
  onChange?: (event: { target: { value: string }; currentTarget: { value: string } }) => void;
  onValueChange?: (value: string) => void;
}

export function Select(props: SelectProps): JSX.Element {
  return (
    <div className="inputForm inputForm--select">
      <CustomSelect
        surface="console"
        id={props.id}
        labelId={props['aria-labelledby']}
        ariaLabel={props['aria-label']}
        ariaDescribedBy={props['aria-describedby']}
        ariaInvalid={props['aria-invalid']}
        testId={props['data-testid']}
        className={props.className}
        value={props.value}
        disabled={props.disabled}
        options={props.options}
        onChange={(value) => {
          const target = { value };
          props.onChange?.({ target, currentTarget: target });
          props.onValueChange?.(value);
        }}
      />
    </div>
  );
}

/* -------------------------------------------------------------------- 开关 */

export interface SwitchProps {
  label: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
  id?: string;
  className?: string;
  'data-testid'?: string;
}

/** 原生 checkbox 换成开关的样子：整行是可点的 label，方向键与空格照旧。 */
export function Switch({
  label,
  checked,
  onChange,
  disabled = false,
  id,
  className,
  'data-testid': testId,
}: SwitchProps): JSX.Element {
  return (
    <label className={className === undefined ? 'row' : 'row ' + className}>
      <span className="row__text">
        <span className="row__label">{label}</span>
      </span>
      <span className="switch">
        <input
          type="checkbox"
          role="switch"
          {...(id === undefined ? {} : { id })}
          {...(testId === undefined ? {} : { 'data-testid': testId })}
          checked={checked}
          disabled={disabled}
          onChange={(event) => onChange(event.target.checked)}
        />
        <i aria-hidden="true" />
      </span>
    </label>
  );
}

/* -------------------------------------------------------------------- 状态 */

export type StatusTone = 'ok' | 'warn' | 'danger' | 'muted' | 'off';

export interface StatusProps {
  children: ReactNode;
  tone?: StatusTone;
}

/** 一句可读的状态：语气只上色，含义始终在文字里。 */
export function Status({ children, tone = 'muted' }: StatusProps): JSX.Element {
  return (
    <span className="status" data-tone={tone}>
      {children}
    </span>
  );
}
