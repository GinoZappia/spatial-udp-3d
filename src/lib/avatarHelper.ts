import { Alert, Platform } from 'react-native';
import * as ImagePicker from 'expo-image-picker';

async function cropImageUriToDataUrlWeb(uri: string, targetSize: number = 160): Promise<string> {
  return new Promise((resolve, reject) => {
    const img = new window.Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      try {
        const canvas = document.createElement('canvas');
        canvas.width = targetSize;
        canvas.height = targetSize;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve(uri);
          return;
        }
        const side = Math.min(img.width, img.height);
        const sx = (img.width - side) / 2;
        const sy = (img.height - side) / 2;
        ctx.drawImage(img, sx, sy, side, side, 0, 0, targetSize, targetSize);
        resolve(canvas.toDataURL('image/jpeg', 0.82));
      } catch {
        resolve(uri);
      }
    };
    img.onerror = () => reject(new Error('Could not decode selected image'));
    img.src = uri;
  });
}

/**
 * Picks a single profile photo on Web or Mobile and returns a lightweight
 * square data URL (plus original URI) that renders cleanly inside the 3D scene
 * and persists in AsyncStorage / Supabase Storage.
 */
export async function pickProfileAvatarImage(): Promise<{
  dataUrl: string;
  uri: string;
  mimeType: string;
} | null> {
  const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
  if (!perm.granted) {
    if (Platform.OS === 'web') {
      window.alert('Please allow photo access so you can select a profile picture.');
    } else {
      Alert.alert(
        'Photo Library Permission',
        'Please allow photo library access to pick a profile picture for your 3D tracker.'
      );
    }
    return null;
  }

  const result = await ImagePicker.launchImageLibraryAsync({
    mediaTypes: ['images'],
    allowsMultipleSelection: false,
    allowsEditing: true,
    aspect: [1, 1],
    quality: 0.75,
    base64: Platform.OS !== 'web',
  });

  if (result.canceled || !result.assets || result.assets.length === 0) {
    return null;
  }

  const asset = result.assets[0];
  const mimeType = asset.mimeType || 'image/jpeg';

  if (Platform.OS === 'web') {
    try {
      const dataUrl = await cropImageUriToDataUrlWeb(asset.uri, 160);
      return { dataUrl, uri: dataUrl, mimeType: 'image/jpeg' };
    } catch {
      return { dataUrl: asset.uri, uri: asset.uri, mimeType };
    }
  }

  const dataUrl = asset.base64
    ? `data:${mimeType};base64,${asset.base64}`
    : asset.uri;

  return { dataUrl, uri: asset.uri, mimeType };
}
