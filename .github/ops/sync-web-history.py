# Appended to the matching retention library by the Studio operator job.
def reconcile():
    check(os.getuid()==0)
    with contextlib.ExitStack() as stack:
        for name in ('vernatun-studio-transfer','vernatun-studio-install','content-factory-deploy'):
            f = stack.enter_context(Path('/run/lock/'+name+'.lock').open('r'))
            fcntl.flock(f, fcntl.LOCK_EX|fcntl.LOCK_NB)
        path = owned_directory(WEB/'backups')/'.studio-retention-v1.json'
        check(path.is_file())
        running = live()
        health()
        state = load_state(path,running)
        check(state['worker']['history'][0]==running['worker'])
        last = state['web']['history'][0]
        if running['web']==last:
            print('STUDIO_HISTORY_CURRENT')
            return
        # Pair from the previously confirmed deployment. For later updates
        # require the gateway's completed receipt and the exact previous head.
        if (running['web'],last) != ('479a647c204f13b85b3a565886bfbea97abfef56',
                                    '81ba5ce977ff69d8ec5e3f0b01f989760e093902'):
            file = real(Path('/var/lib/nt-direct/Vernatun-Content-Factory.json'))
            st = file.stat()
            check(stat.S_ISREG(st.st_mode) and st.st_uid==0 and not st.st_mode & 0o077 and st.st_size<65536)
            entry = json.loads(file.read_bytes())
            check(entry['phase']=='deployed' and entry['pending'] is False)
            receipt = entry['record']
            check(receipt['project']=='Vernatun-Content-Factory' and receipt['mode']=='deploy'
                  and receipt['status']=='deployed' and receipt['reason']=='none'
                  and receipt['sha']==running['web']==receipt['current'] and receipt['previous']==last)
        updated = direct_history(state,running)
        check(updated['web']['history'][:2]==[running['web'],last] and updated['worker']==state['worker'])
        check_history(updated,running)
        check(live()==running and load_state(path,running)==state)
        write_state(path,updated)
        check(load_state(path,running)==updated)
        print('STUDIO_HISTORY_RECORDED')


reconcile()
