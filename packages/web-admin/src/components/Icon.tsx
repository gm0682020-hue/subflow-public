export type IconName =
  | 'brand'
  | 'overview'
  | 'reports'
  | 'receipts'
  | 'orders'
  | 'transactions'
  | 'users'
  | 'subscriptions'
  | 'catalog'
  | 'marketing'
  | 'panels'
  | 'settings'
  | 'security'
  | 'audit'
  | 'docs'
  | 'search'
  | 'sun'
  | 'moon'
  | 'globe'
  | 'logout'
  | 'refresh'
  | 'menu'
  | 'plus'
  | 'check'
  | 'alert'
  | 'wallet'
  | 'user'
  | 'zap'
  | 'server'
  | 'sliders'
  | 'shield'
  | 'rotate-ccw'
  | 'sparkles';

export function Icon(props: {
  name: IconName;
  size?: 'xs' | 'sm' | 'md' | 'lg';
  className?: string;
}) {
  const sz = props.size ?? 'sm';
  const cls = `ui-icon ui-icon-${sz}${props.className ? ` ${props.className}` : ''}`;

  const common = {
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: props.name === 'brand' ? 2 : 1.85,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
    class: cls,
    'aria-hidden': 'true' as const,
  };

  switch (props.name) {
    case 'brand':
      return (
        <svg {...common}>
          <path d="M12 2 3.5 6.8v10.4L12 22l8.5-4.8V6.8L12 2Z" />
          <path d="M8.5 12.2 11 14.7l4.8-5.2" />
        </svg>
      );
    case 'overview':
      return (
        <svg {...common}>
          <rect x="3" y="3" width="7" height="9" rx="1.5" />
          <rect x="14" y="3" width="7" height="5" rx="1.5" />
          <rect x="14" y="12" width="7" height="9" rx="1.5" />
          <rect x="3" y="16" width="7" height="5" rx="1.5" />
        </svg>
      );
    case 'reports':
      return (
        <svg {...common}>
          <path d="M3 3v18h18" />
          <path d="m7 14 4-4 4 3 5-6" />
        </svg>
      );
    case 'receipts':
      return (
        <svg {...common}>
          <path d="M4 3h16v18l-2.5-1.6L15 21l-3-1.8L9 21l-2.5-1.6L4 21V3Z" />
          <path d="M8 8h8" />
          <path d="M8 12h8" />
          <path d="M8 16h5" />
        </svg>
      );
    case 'orders':
      return (
        <svg {...common}>
          <path d="M6 7h12l1 13H5L6 7Z" />
          <path d="M9 7a3 3 0 0 1 6 0" />
        </svg>
      );
    case 'transactions':
    case 'wallet':
      return (
        <svg {...common}>
          <rect x="2" y="5" width="20" height="14" rx="2.5" />
          <path d="M2 10h20" />
          <path d="M16 14h2" />
        </svg>
      );
    case 'users':
    case 'user':
      return (
        <svg {...common}>
          <circle cx="9" cy="8" r="3.5" />
          <path d="M3 20c0-3.2 2.7-5.5 6-5.5s6 2.3 6 5.5" />
          <circle cx="17.5" cy="9.5" r="2.2" />
          <path d="M16.5 14.7c2.3.4 4.2 2.1 4.5 4.8" />
        </svg>
      );
    case 'subscriptions':
      return (
        <svg {...common}>
          <path d="M21 7.5 12 3 3 7.5 12 12l9-4.5Z" />
          <path d="M3 12.2 12 16.7l9-4.5" />
          <path d="M3 16.9 12 21.4l9-4.5" />
        </svg>
      );
    case 'catalog':
      return (
        <svg {...common}>
          <path d="M20.6 13.4 13.4 20.6a2 2 0 0 1-2.8 0L3 13V4h9l8.6 8.6a2 2 0 0 1 0 2.8Z" />
          <circle cx="7.5" cy="8.5" r="1.2" />
        </svg>
      );
    case 'marketing':
      return (
        <svg {...common}>
          <path d="m3 11 16-6v14L3 13v-2Z" />
          <path d="M7 14.5 8.5 20" />
        </svg>
      );
    case 'panels':
    case 'server':
      return (
        <svg {...common}>
          <rect x="3" y="4" width="18" height="7" rx="2" />
          <rect x="3" y="13" width="18" height="7" rx="2" />
          <circle cx="7" cy="7.5" r="1" />
          <circle cx="7" cy="16.5" r="1" />
          <path d="M11 7.5h6" />
          <path d="M11 16.5h6" />
        </svg>
      );
    case 'settings':
    case 'sliders':
      return (
        <svg {...common}>
          <path d="M4 21v-7" />
          <path d="M4 10V3" />
          <path d="M12 21v-9" />
          <path d="M12 8V3" />
          <path d="M20 21v-5" />
          <path d="M20 12V3" />
          <path d="M2 14h4" />
          <path d="M10 8h4" />
          <path d="M18 16h4" />
        </svg>
      );
    case 'security':
    case 'shield':
      return (
        <svg {...common}>
          <path d="M12 2 4 5.5v6c0 5 3.4 9.2 8 10.5 4.6-1.3 8-5.5 8-10.5v-6L12 2Z" />
          <path d="m9 12 2 2 4-4" />
        </svg>
      );
    case 'audit':
      return (
        <svg {...common}>
          <path d="M8 6h13" />
          <path d="M8 12h13" />
          <path d="M8 18h13" />
          <path d="M3 6h.01" />
          <path d="M3 12h.01" />
          <path d="M3 18h.01" />
        </svg>
      );
    case 'docs':
      return (
        <svg {...common}>
          <path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20" />
          <path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2Z" />
        </svg>
      );
    case 'search':
      return (
        <svg {...common}>
          <circle cx="11" cy="11" r="7" />
          <path d="m20 20-3.5-3.5" />
        </svg>
      );
    case 'sun':
      return (
        <svg {...common}>
          <circle cx="12" cy="12" r="4" />
          <path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41" />
        </svg>
      );
    case 'moon':
      return (
        <svg {...common}>
          <path d="M21 12.8A8.5 8.5 0 1 1 11.2 3a6.5 6.5 0 0 0 9.8 9.8Z" />
        </svg>
      );
    case 'globe':
      return (
        <svg {...common}>
          <circle cx="12" cy="12" r="9" />
          <path d="M3 12h18" />
          <path d="M12 3a14 14 0 0 1 0 18 14 14 0 0 1 0-18Z" />
        </svg>
      );
    case 'logout':
      return (
        <svg {...common}>
          <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
          <path d="m16 17 5-5-5-5" />
          <path d="M21 12H9" />
        </svg>
      );
    case 'refresh':
      return (
        <svg {...common}>
          <path d="M21 12a9 9 0 1 1-2.64-6.36" />
          <path d="M21 3v6h-6" />
        </svg>
      );
    case 'menu':
      return (
        <svg {...common}>
          <path d="M4 7h16" />
          <path d="M4 12h16" />
          <path d="M4 17h16" />
        </svg>
      );
    case 'plus':
      return (
        <svg {...common}>
          <path d="M12 5v14" />
          <path d="M5 12h14" />
        </svg>
      );
    case 'check':
      return (
        <svg {...common}>
          <path d="m5 12 4.5 4.5L19 7" />
        </svg>
      );
    case 'alert':
      return (
        <svg {...common}>
          <path d="M12 9v4" />
          <path d="M12 17h.01" />
          <path d="m10.3 3.9-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.7-3.1l-8-14a2 2 0 0 0-3.4 0Z" />
        </svg>
      );
    case 'zap':
    case 'sparkles':
      return (
        <svg {...common}>
          <path d="M13 2 4 14h7l-1 8 9-12h-7l1-8Z" />
        </svg>
      );
    case 'rotate-ccw':
      return (
        <svg {...common}>
          <path d="M3 12a9 9 0 1 0 3-6.7L3 8" />
          <path d="M3 3v5h5" />
        </svg>
      );
  }
}
