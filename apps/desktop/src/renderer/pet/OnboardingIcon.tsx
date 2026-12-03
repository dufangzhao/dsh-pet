const paths = {
  local: 'M3 3h10v7H3zM3 10l-1.5 3h13L13 10',
  remote: 'M14 8a6 6 0 1 1-12 0 6 6 0 0 1 12 0ZM2 8h12M8 2c3 3 3 9 0 12M8 2c-3 3-3 9 0 12',
  gateway: 'm2 5 6-3 6 3-6 3-6-3Zm0 3 6 3 6-3M2 11l6 3 6-3',
  settings: 'M2 4h4m3 0h5M2 8h8m3 0h1M2 12h2m3 0h7M6 2.5v3m4 1v3m-6 1v3',
  back: 'M13 8H3m4-4L3 8l4 4',
  repick: 'M3 6.5a5 5 0 1 1 1 5M3 3.5v3h3',
} as const;

export function OnboardingIcon({
  name,
  size = 16,
}: {
  name: keyof typeof paths;
  size?: number;
}): React.JSX.Element {
  return (
    <svg
      aria-hidden="true"
      focusable="false"
      viewBox="0 0 16 16"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={paths[name]} />
    </svg>
  );
}
