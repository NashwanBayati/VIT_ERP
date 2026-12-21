import { View } from 'react-native';
import { Stack } from 'expo-router';
import App from '../../App';
import { BottomNav } from '../components/BottomNav';

export default function RootLayout() {
  return (
    <App>
      <View style={{ flex: 1 }}>
        <View style={{ flex: 1 }}>
          <Stack screenOptions={{ headerShown: false }} />
        </View>
        <BottomNav />
      </View>
    </App>
  );
}
