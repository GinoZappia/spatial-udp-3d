/**
 * Design tokens extracted from Google Stitch DESIGN.md ("Spatial UDP 3D")
 * Project: projects/14781284658446399416
 */
export const stitch = {
  colors: {
    primary: '#FFECB9',
    onPrimary: '#3C2F00',
    primaryContainer: '#FACC15', // Phosphor Gold — primary locks, active floor, primary CTAs
    onPrimaryContainer: '#231B00',
    secondary: '#7BD0FF', // Ice Cyan — live UDP bridge links, Unreal coords
    onSecondary: '#00354A',
    secondaryContainer: '#00A6E0',
    onSecondaryContainer: '#001E2C',
    tertiary: '#C7F5FF',
    tertiaryContainer: '#33E4FF',
    success: '#4ADE80',
    onSuccess: '#052E16',
    successContainer: '#14532D',
    onSuccessContainer: '#DCFCE7',
    warning: '#FBBF24',
    error: '#FFB4AB',
    errorContainer: '#93000A',
    background: '#090D16', // Stealth Navy
    onBackground: '#DFE2EF',
    surface: '#0F131C',
    surfaceLowest: '#0A0E17',
    surfaceLow: '#141923',
    surfaceContainer: '#1C212E',
    surfaceHigh: '#252B3A',
    surfaceHighest: '#313747',
    onSurface: '#DFE2EF',
    onSurfaceVariant: '#B8C0D2',
    outline: '#8D909D',
    outlineVariant: '#323846',
  },
  radius: {
    sm: 4,
    default: 8,
    md: 12,
    lg: 16,
    full: 9999,
  },
  spacing: {
    xs: 4,
    sm: 8,
    md: 12,
    lg: 16,
    xl: 24,
  },
} as const;
