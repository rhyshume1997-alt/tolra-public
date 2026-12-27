"""STEP bytes to solid B-rep metrics in mm. No mesh approximations, filenames, metadata or prices."""
from io import BytesIO
from math import isfinite, prod

from OCP.Bnd import Bnd_Box
from OCP.BRepAdaptor import BRepAdaptor_Surface
from OCP.BRepBndLib import BRepBndLib
from OCP.BRepCheck import BRepCheck_Analyzer
from OCP.BRepGProp import BRepGProp
from OCP.GeomAbs import GeomAbs_Cylinder
from OCP.GProp import GProp_GProps
from OCP.IFSelect import IFSelect_RetDone
from OCP.STEPControl import STEPControl_Reader
from OCP.TopAbs import TopAbs_FACE, TopAbs_SOLID
from OCP.TopExp import TopExp_Explorer
from OCP.TopoDS import TopoDS

ALLOWANCE_MM = 5


def parts(shape, kind):
    explorer = TopExp_Explorer(shape, kind)
    while explorer.More():
        yield explorer.Current()
        explorer.Next()


def parse_step(data: bytes) -> dict:
    reader = STEPControl_Reader()
    if not data.rstrip().endswith(b"END-ISO-10303-21;") or reader.ReadStream("drawing.step", BytesIO(data)) != IFSelect_RetDone:
        raise ValueError("Invalid STEP")
    reader.SetSystemLengthUnit(1.0)  # OCCT converts the source length unit into millimetres.
    roots = reader.NbRootsForTransfer()
    if not roots or reader.TransferRoots() != roots:
        raise ValueError("Incomplete STEP transfer")

    box = Bnd_Box()
    volume = area = 0.0
    solids = cylinders = 0
    for solid in parts(reader.OneShape(), TopAbs_SOLID):
        if not BRepCheck_Analyzer(solid).IsValid():
            raise ValueError("Invalid solid")
        BRepBndLib.AddOptimal_s(solid, box, False, False)
        mass = GProp_GProps()
        BRepGProp.VolumeProperties_s(solid, mass, True)
        surface = GProp_GProps()
        BRepGProp.SurfaceProperties_s(solid, surface)
        volume += abs(mass.Mass())
        area += surface.Mass()
        solids += 1
        for face in parts(solid, TopAbs_FACE):
            if BRepAdaptor_Surface(TopoDS.Face_s(face)).GetType() == GeomAbs_Cylinder:
                cylinders += 1

    if not solids or box.IsVoid() or box.IsOpen():
        raise ValueError("No bounded solids")
    bounds = box.Get()
    sizes = sorted((bounds[i + 3] - bounds[i] for i in range(3)), reverse=True)
    envelope = prod(sizes)
    if not all(isfinite(x) and x > 0 for x in (volume, area, envelope)) or volume > envelope * 1.000001:
        raise ValueError("Invalid geometry")
    axes = ("length", "width", "height")
    dims = {axis: round(size, 1) for axis, size in zip(axes, sizes)}
    stock = {axis: round(size + ALLOWANCE_MM, 1) for axis, size in zip(axes, sizes)}
    removal = round(max(0.0, 1 - volume / envelope), 6)
    volume_cm3 = round(volume / 1000, 6)
    area_cm2 = round(area / 100, 6)

    def dimensions(values):
        return " × ".join(f"{x:.1f}" for x in values.values())

    return {
        "units": "mm", "bounding_box_mm": dims, "recommended_stock_mm": stock,
        "stock_is_estimate": True, "stock_allowance_mm_per_axis": ALLOWANCE_MM,
        "volume_cm3": volume_cm3, "bounding_box_volume_cm3": round(envelope / 1000, 6),
        "removal_ratio": removal, "surface_area_cm2": area_cm2,
        "solid_count": solids, "cylindrical_face_count": cylinders,
        "summary": (
            f"STEP geometry: bounds {dimensions(dims)} mm, estimated stock {dimensions(stock)} mm "
            f"(+{ALLOWANCE_MM} mm per axis), volume {volume_cm3} cm³, area {area_cm2} cm², "
            f"removal from bounds {removal:.1%}, solids {solids}, cylindrical faces {cylinders}."
        ),
    }
