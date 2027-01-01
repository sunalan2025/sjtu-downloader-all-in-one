import { useEffect, useRef } from 'react'
import { useAppStore } from '../store/app'
import { CloudDrive } from '../features/cloud-drive/CloudDrive'

/** Account changes discard selections, cached paths and the internal clipboard. */
export function CloudPanExplorer() {
  const account = useAppStore(state => state.cloudUserToken)
  const prevAccountRef = useRef(account)
  useEffect(() => {
    if (prevAccountRef.current !== account) {
      prevAccountRef.current = account
      const st = useAppStore.getState()
      st.setCloudSpaceInfo(null)
      st.setCloudSearchDirectory({ path: '/', items: [] })
    }
  }, [account])
  return <CloudDrive key={account || 'signed-out'} />
}
