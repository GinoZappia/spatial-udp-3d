import React, { useMemo } from 'react';
import { Platform, StyleSheet, View } from 'react-native';
import QRCode from 'qrcode';

interface QrCodeMatrixProps {
  value: string;
  size?: number;
  quietZoneModules?: number;
  darkColor?: string;
  lightColor?: string;
}

interface QrGrid {
  count: number;
  data: Uint8Array;
}

function createQrGrid(value: string): QrGrid | null {
  try {
    const qr = QRCode.create(value || ' ', { errorCorrectionLevel: 'M' });
    return {
      count: qr.modules.size,
      data: qr.modules.data,
    };
  } catch {
    return null;
  }
}

/**
 * Generates a standalone vector SVG string for crisp browser printing (single placard or 30-room floor sheets).
 */
export function buildQrSvgString(
  value: string,
  size: number = 220,
  quietZoneModules: number = 3,
  darkColor: string = '#090D16',
  lightColor: string = '#FFFFFF'
): string {
  const grid = createQrGrid(value);
  if (!grid) {
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 100 100"><rect width="100" height="100" fill="${lightColor}"/></svg>`;
  }

  const total = grid.count + quietZoneModules * 2;
  let pathD = '';
  for (let r = 0; r < grid.count; r++) {
    for (let c = 0; c < grid.count; c++) {
      if (grid.data[r * grid.count + c]) {
        const x = c + quietZoneModules;
        const y = r + quietZoneModules;
        pathD += `M${x} ${y}h1v1h-1z`;
      }
    }
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${total} ${total}" shape-rendering="crispEdges"><rect width="${total}" height="${total}" fill="${lightColor}"/><path d="${pathD}" fill="${darkColor}"/></svg>`;
}

/**
 * Cross-platform scannable QR code renderer:
 * - On Web: renders a crisp inline SVG data image (scales perfectly & prints cleanly).
 * - On iOS/Android: renders a native React Native View matrix with zero native dependencies.
 */
export const QrCodeMatrix: React.FC<QrCodeMatrixProps> = ({
  value,
  size = 180,
  quietZoneModules = 3,
  darkColor = '#090D16',
  lightColor = '#FFFFFF',
}) => {
  const svgDataUri = useMemo(() => {
    if (Platform.OS !== 'web') return null;
    const svg = buildQrSvgString(value, size, quietZoneModules, darkColor, lightColor);
    return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
  }, [value, size, quietZoneModules, darkColor, lightColor]);

  const grid = useMemo(() => {
    if (Platform.OS === 'web') return null;
    return createQrGrid(value);
  }, [value]);

  if (Platform.OS === 'web' && svgDataUri) {
    return (
      <View
        style={[
          styles.frame,
          { width: size, height: size, backgroundColor: lightColor },
        ]}
      >
        {React.createElement('img', {
          src: svgDataUri,
          alt: 'Room QR Code',
          width: size,
          height: size,
          style: { width: size, height: size, display: 'block', imageRendering: 'pixelated' },
        })}
      </View>
    );
  }

  if (!grid) {
    return <View style={[styles.frame, { width: size, height: size, backgroundColor: lightColor }]} />;
  }

  const totalModules = grid.count + quietZoneModules * 2;
  const cellSize = Math.floor(size / totalModules) || 2;
  const actualSize = cellSize * totalModules;
  const pad = quietZoneModules * cellSize;

  const rows: React.ReactNode[] = [];
  for (let r = 0; r < grid.count; r++) {
    const cells: React.ReactNode[] = [];
    for (let c = 0; c < grid.count; c++) {
      const dark = Boolean(grid.data[r * grid.count + c]);
      cells.push(
        <View
          key={c}
          style={{
            width: cellSize,
            height: cellSize,
            backgroundColor: dark ? darkColor : lightColor,
          }}
        />
      );
    }
    rows.push(
      <View key={r} style={styles.row}>
        {cells}
      </View>
    );
  }

  return (
    <View
      style={[
        styles.frame,
        {
          width: actualSize,
          height: actualSize,
          padding: pad,
          backgroundColor: lightColor,
        },
      ]}
    >
      {rows}
    </View>
  );
};

const styles = StyleSheet.create({
  frame: {
    borderRadius: 10,
    overflow: 'hidden',
    alignItems: 'center',
    justifyContent: 'center',
  },
  row: {
    flexDirection: 'row',
  },
});
