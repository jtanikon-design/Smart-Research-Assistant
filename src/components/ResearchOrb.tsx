interface BrandMarkProps {
  className?: string;
}

export function BrandMark({ className = 'w-6 h-6' }: BrandMarkProps) {
  return (
    <svg
      viewBox="0 0 28 28"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      aria-hidden="true"
    >
      <circle cx="14" cy="14" r="12" fill="#E5482E" />
      <path
        d="M8.5 14C8.5 10.9624 10.9624 8.5 14 8.5C17.0376 8.5 19.5 10.9624 19.5 14"
        stroke="#FFFFFF"
        strokeWidth="2.4"
        strokeLinecap="round"
      />
      <circle cx="14" cy="16.5" r="2.2" fill="#FFFFFF" />
    </svg>
  );
}

interface ResearchOrbProps {
  size?: 'sm' | 'md';
}

export function ResearchOrb({ size = 'md' }: ResearchOrbProps) {
  const dim = size === 'sm' ? 'w-6 h-6' : 'w-9 h-9';
  return (
    <div
      aria-hidden="true"
      className={`${dim} rounded-full research-orb-core relative shrink-0 ring-1 ring-emerald-400/25`}
    >
      <span className="absolute inset-1 rounded-full bg-gradient-to-tr from-transparent via-teal-200/15 to-white/25" />
    </div>
  );
}
