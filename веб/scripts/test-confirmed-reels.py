import runpy
import sqlite3
from pathlib import Path

store = runpy.run_path(str(Path(__file__).with_name("growth-analytics-store.py")))
db = sqlite3.connect(":memory:")
store["initialize"](db)
day = "2026-12-10"
read = lambda: store["confirmed_reels"](db, {"a":day})
assert read() == {}
for i,(source,card,date,name,value) in enumerate([
    ("instagram","a",day,"views",42),("instagram","a",day,"saves",0),
    ("instagram","a",day,"views",56),("instagram","a",day,"shares",3),
    ("instagram","b",day,"views",70),("instagram","a","2026-11-10","views",10),
    ("youtube","a",day,"views",90)]):
    db.execute("INSERT INTO media_observations VALUES(?,?,?,?,?,?,?,?,?,?,?)",
               (source,str(i),name,value,card,f"{day}T10:0{i}:00Z","2026-12","2026-W50",None,None,date))
assert read()=={"a":{"views":56,"saves":0,"shares":3,"measuredAt":day+"T10:03:00Z"}}
print("Confirmed Reels OK")
