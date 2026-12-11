"""The 22 venues OpenPapers covers, with the years it lists for each and where this package reads them from.

`source` names a module in openpapers/sources/. `lazy` means the listing has no abstracts, so they are read from
each paper's page for the papers a tool call returns. `login` means the source needs the user's own login.
Years are OpenPapers' own coverage (its README); a year is only served when the source actually has it.
"""
from __future__ import annotations

from dataclasses import dataclass, field


def yrs(*spec: int | tuple[int, int]) -> list[int]:
    out: list[int] = []
    for s in spec:
        out += list(range(s[0], s[1] + 1)) if isinstance(s, tuple) else [s]
    return sorted(set(out))


@dataclass(frozen=True)
class Venue:
    key: str
    name: str
    full_name: str
    years: list[int]
    source: str
    lazy: bool = False
    login: bool = False
    note: str = ""
    extra: dict = field(default_factory=dict)


VENUES: dict[str, Venue] = {v.key: v for v in [
    Venue("neurips", "NeurIPS", "Conference on Neural Information Processing Systems", yrs((1987, 2024)), "neurips", lazy=True),
    Venue("icml", "ICML", "International Conference on Machine Learning", yrs((2013, 2026)), "pmlr"),
    Venue("iclr", "ICLR", "International Conference on Learning Representations", yrs((2013, 2026)), "openreview", login=True,
          extra={"venueid": "ICLR.cc/{year}/Conference"}),
    Venue("aaai", "AAAI", "AAAI Conference on Artificial Intelligence", yrs((2010, 2026)), "local",
          note="AAAI's proceedings site (ojs.aaai.org) answers scripts with a bot challenge, which is not bypassed."),
    Venue("cvpr", "CVPR", "IEEE/CVF Conference on Computer Vision and Pattern Recognition", yrs((2013, 2026)), "cvf", lazy=True),
    Venue("colt", "COLT", "Conference on Learning Theory", yrs((2011, 2026)), "pmlr"),
    Venue("uai", "UAI", "Conference on Uncertainty in Artificial Intelligence", yrs((2015, 2026)), "pmlr",
          note="PMLR has UAI from 2017 on; earlier years are on auai.org (use local OpenPapers data)."),
    Venue("jmlr", "JMLR", "Journal of Machine Learning Research", yrs((2000, 2026)), "jmlr", lazy=True),
    Venue("aistats", "AISTATS", "International Conference on Artificial Intelligence and Statistics",
          yrs(1995, 1997, 1999, 2001, 2003, 2005, (2009, 2026)), "pmlr"),
    Venue("ijcai", "IJCAI", "International Joint Conference on Artificial Intelligence", yrs((2017, 2026)), "ijcai", lazy=True),
    Venue("acl", "ACL", "Annual Meeting of the Association for Computational Linguistics", yrs((1979, 2026)), "anthology"),
    Venue("emnlp", "EMNLP", "Conference on Empirical Methods in Natural Language Processing", yrs((1996, 2026)), "anthology"),
    Venue("naacl", "NAACL", "North American Chapter of the Association for Computational Linguistics",
          yrs(2000, 2001, 2003, 2004, 2006, 2007, 2009, 2010, 2012, 2013, 2015, 2016, 2018, 2019, 2021, 2022, 2024, 2025), "anthology"),
    Venue("iccv", "ICCV", "IEEE/CVF International Conference on Computer Vision", yrs(2013, 2015, 2017, 2019, 2021, 2023, 2025), "cvf", lazy=True),
    Venue("eccv", "ECCV", "European Conference on Computer Vision", yrs(2018, 2020, 2022, 2024, 2026), "eccv", lazy=True),
    Venue("tacl", "TACL", "Transactions of the Association for Computational Linguistics", yrs((2013, 2026)), "anthology"),
    Venue("eacl", "EACL", "Conference of the European Chapter of the Association for Computational Linguistics",
          yrs(1983, 1985, 1987, 1989, 1991, 1993, 1995, 1999, 2003, 2006, 2009, 2012, 2014, 2017, 2021, (2023, 2024), 2026), "anthology"),
    Venue("coling", "COLING", "International Conference on Computational Linguistics",
          yrs(1965, 1967, 1969, 1973, 1980, 1982, 1986, 1988, 1990, 1992, 1994, 1996, 2000, 2002, 2004, 2008, 2010, 2012, 2014,
              2016, 2018, 2020, 2022, (2024, 2025)), "anthology"),
    Venue("colm", "COLM", "Conference on Language Modeling", yrs((2024, 2026)), "openreview", login=True,
          extra={"venueid": "colmweb.org/COLM/{year}/Conference"}),
    Venue("corl", "CoRL", "Conference on Robot Learning", yrs((2017, 2025)), "pmlr"),
    Venue("aamas", "AAMAS", "International Conference on Autonomous Agents and Multiagent Systems", yrs((2013, 2026)), "aamas",
          note="The proceedings publish no abstracts, so `abstract` is empty (use local OpenPapers data for abstracts)."),
    Venue("ecai", "ECAI", "European Conference on Artificial Intelligence", yrs(2006, 2008, 2010, 2012, 2014, 2016, 2020, (2023, 2025)),
          "local", note="ECAI's proceedings (IOS Press) are not reachable by scripts."),
]}
