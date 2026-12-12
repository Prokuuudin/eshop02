import { notFound } from 'next/navigation'
import { getServerUser } from '@/lib/server-auth'
import { canManageTestAddresses } from '@/lib/mailings/test-addresses'
import { TestAddressManager } from './TestAddressManager'

/** Stage 5c allowlist of test letter addresses: platform admin with marketing.manage and users.manage. */
export default async function TestAddressesPage(): Promise<React.ReactElement> {
    const user = await getServerUser();
    if (!user || !canManageTestAddresses(user)) notFound();
    return <TestAddressManager />;
}
