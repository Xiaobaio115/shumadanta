"""Bounded original-coordinate facial/body controls; no implicit appearance change.
Pairs expand symmetrically. CHIN_LENGTH moves only the second anchor. Feature
order is recipe order, then pair order, then first/second endpoint. Units use the
physical short edge, avoiding aspect distortion. Zero amounts are exact no-ops.
"""
import math
from .errors import WorkerError
FEATURES = {"FACE_WIDTH":2,"JAW_WIDTH":2,"CHIN_LENGTH":2,"EYE_WIDTH":4,"EYE_HEIGHT":4,"NOSE_WIDTH":2,"LIP_WIDTH":2,"SHOULDERS":2,"WAIST":2,"HIPS":2,"LIMB":2}
FIELDS = {"id","kind","version","enabled","groupId","feature","anchors","amount"}

def validate_targets(targets):
    if not isinstance(targets,list) or len(targets)>32:
        raise WorkerError("INVALID_RECIPE_PARAMETER")
    ids, groups = set(),set()
    for target in targets:
        if not isinstance(target,dict) or target.get("kind")!="PAIRED_RESHAPE":
            raise WorkerError("UNSUPPORTED_FEATURE")
        if set(target)!=FIELDS:
            raise WorkerError("INVALID_RECIPE")
        for key in ("id","groupId"):
            v=target[key]
            if not isinstance(v,str) or not v.strip() or len(v)>100:
                raise WorkerError("INVALID_RECIPE_PARAMETER")
        f=target["feature"]
        if not isinstance(f,str) or f not in FEATURES or target["id"] in ids or (target["groupId"],f) in groups:
            raise WorkerError("INVALID_RECIPE_PARAMETER")
        ids.add(target["id"]);groups.add((target["groupId"],f))
        if type(target["version"]) is not int or target["version"]!=1 or type(target["enabled"]) is not bool:
            raise WorkerError("INVALID_RECIPE_PARAMETER")
        v=target["amount"]
        if type(v) not in (int,float) or not -1<=v<=1 or not math.isfinite(v):
            raise WorkerError("INVALID_RECIPE_PARAMETER")
        anchors=target["anchors"]
        if not isinstance(anchors,list) or len(anchors)!=FEATURES[f]:
            raise WorkerError("INVALID_RECIPE_PARAMETER")
        for p in anchors:
            if not isinstance(p,list) or len(p)!=2 or any(type(n) not in (int,float) or not 0<=n<=1 or not math.isfinite(n) for n in p):
                raise WorkerError("INVALID_RECIPE_PARAMETER")
        # Coincident anchors do not describe an axis. Tiny faces remain editable.
        if any(math.hypot(anchors[i+1][0]-anchors[i][0],anchors[i+1][1]-anchors[i][1])<1e-5 for i in range(0,len(anchors),2)):
            raise WorkerError("INVALID_RECIPE_PARAMETER")

def control_points(targets,width,height):
    short=max(1,min(width,height))
    for target in targets:
        if not target["enabled"] or target["amount"]==0: continue
        a=target["anchors"]
        for i in range(0,len(a),2):
            x,y=a[i];u,v=a[i+1]
            dx,dy=(u-x)*(width-1)/short,(v-y)*(height-1)/short
            length=math.hypot(dx,dy)
            if length==0: continue
            chin=target["feature"]=="CHIN_LENGTH"
            radius=max(.006,min(.25,length*(.22 if chin else .45)))
            distance=min(length*(.035 if chin else .08),radius*.25)*target["amount"]
            for j,sign in ((1,1),) if chin else ((0,-1),(1,1)):
                yield {"id":target["id"]+"/"+str(i+j),"kind":"TRANSLATE","version":1,"enabled":True,
                    "x":a[i+j][0],"y":a[i+j][1],"dx":dx/length*distance*sign,"dy":dy/length*distance*sign,"radius":radius,"strength":1}
