"""Entry point for `python -m mrh` and the frozen backend binary (`mrh-backend serve|mcp|...`)."""
import multiprocessing

from mrh.cli import app

if __name__ == "__main__":
    multiprocessing.freeze_support()
    app()
