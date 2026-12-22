import json, sys
words = open(sys.argv[1], encoding="utf-8").read().split()
json.dump({"words": len(words), "marker": "counted-by-skill"}, open(sys.argv[2], "w"))
print(len(words))
