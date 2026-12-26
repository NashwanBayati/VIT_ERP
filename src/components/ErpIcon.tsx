import { Image } from 'react-native';

// Original, bundled monochrome artwork. No icon-font load or extra native
// dependency is needed, and tintColor keeps the same visual language on web/iOS/Android.
const icons = {
  plus: require('../../assets/erp-icons/plus.png'),
  save: require('../../assets/erp-icons/save.png'),
  eye: require('../../assets/erp-icons/eye.png'),
  edit: require('../../assets/erp-icons/edit.png'),
  delete: require('../../assets/erp-icons/delete.png'),
  search: require('../../assets/erp-icons/search.png'),
  print: require('../../assets/erp-icons/print.png'),
  first: require('../../assets/erp-icons/first.png'),
  previous: require('../../assets/erp-icons/previous.png'),
  next: require('../../assets/erp-icons/next.png'),
  last: require('../../assets/erp-icons/last.png'),
  home: require('../../assets/erp-icons/home.png'),
  invoice: require('../../assets/erp-icons/invoice.png'),
  box: require('../../assets/erp-icons/box.png'),
  warehouse: require('../../assets/erp-icons/warehouse.png'),
  users: require('../../assets/erp-icons/users.png'),
  wallet: require('../../assets/erp-icons/wallet.png'),
  truck: require('../../assets/erp-icons/truck.png'),
  expenses: require('../../assets/erp-icons/expenses.png'),
  shield: require('../../assets/erp-icons/shield.png'),
  support: require('../../assets/erp-icons/support.png'),
  company: require('../../assets/erp-icons/company.png'),
  logout: require('../../assets/erp-icons/logout.png'),
  menu: require('../../assets/erp-icons/menu.png'),
  close: require('../../assets/erp-icons/close.png'),
  refresh: require('../../assets/erp-icons/refresh.png'),
  activate: require('../../assets/erp-icons/activate.png'),
  deactivate: require('../../assets/erp-icons/deactivate.png'),
} as const;

export type ErpIconName = keyof typeof icons;

export function ErpIcon({
  name, size = 20, color = '#43516A',
}: {
  name: ErpIconName;
  size?: number;
  color?: string;
}) {
  // The parent button owns the accessible name, not the decorative image.
  return <Image source={icons[name]} accessible={false} resizeMode="contain"
    style={{ width: size, height: size, tintColor: color }} />;
}
