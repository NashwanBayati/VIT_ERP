import { Link, useLocalSearchParams } from 'expo-router';
import { Text, View } from 'react-native';
import { isMasterKind } from '../../masterData/definitions';
import { MasterDataScreen } from '../../masterData/MasterDataScreen';
import { ProductScreen } from '../../products/ProductScreen';

export default function MasterDataRoute() {
  const { kind } = useLocalSearchParams<{ kind: string }>();
  if (!isMasterKind(kind)) {
    return <View><Text>الصفحة غير متاحة.</Text><Link href="/">العودة للرئيسية</Link></View>;
  }
  return kind === 'products' ? <ProductScreen /> : <MasterDataScreen key={kind} kind={kind} />;
}
